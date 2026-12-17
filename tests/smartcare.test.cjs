const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const draft = { documentId: "321", status: "In Progress", version: "1" };
const diagnoses = [{ icd10: "F33.1", type: "Primary", severity: "Medium" }];
const file = new Blob([JSON.stringify({ clientId: "14824", diagnoses })]);
const recordedMapping = {
  ICD10Code: "F33.1*", ICD10CodeId: 69991, SNOMEDCTCode: "16264901000119109", SNOMEDCTCodeId: 194484,
  SNOMEDCTDescription: "Test SNOMED description", DSMDescription: "Test catalog description", Billable: "Y",
};

function loadScript(script, globals) {
  const source = readFileSync(join(__dirname, "../dist", `${script}.js`), "utf8");
  if (script === "smartcare-preflight") {
    globals = {
      location: new URL("https://example.com/AppleseedSmartcareTrain/BasePages/Application.aspx"),
      URL, URLSearchParams, AbortSignal,
      CurrentHistoryId: 1,
      ClientID: 14824,
      document: { querySelector: () => ({ value: "test context" }) },
      fetch: async () => ({ ok: true, text: async () => JSON.stringify([recordedMapping]) }),
      ...globals,
    };
  }
  runInNewContext(source, globals);
  return globals;
}

test("invalid JSON and missing diagnoses stop before SmartCare readback", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: () => assert.fail("Readback must not run for malformed input."),
  });
  const invalidJson = await smartCarePreflight(new Blob(["{"]));
  const emptyDiagnoses = await smartCarePreflight(new Blob(['{"clientId":"14824","diagnoses":[]}']));
  assert.equal(invalidJson.status, "invalid_input");
  assert.equal(emptyDiagnoses.status, "invalid_input");
});

test("an empty list response leaves filing blocked", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: async () => ({ status: "listed", documents: [] }),
  });
  const result = await smartCarePreflight(file);
  assert.equal(result.status, "filing_blocked");
  assert.match(result.reason, /pending-edits check/);
});

test("an exact lookup with an empty catalog result rejects the code", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: async () => ({ status: "listed", documents: [] }),
    fetch: async (url, options) => {
      assert.match(url.pathname, /ICDTenDiagnosisDocumentHandler\.ashx$/);
      assert.match(options.body.get("requestParametersValues"), /\^SearchKeyWord=F99\.99$/);
      assert.equal(options.credentials, "same-origin");
      return { ok: true, text: async () => "[]" };
    },
  });
  const invalidCode = new Blob([JSON.stringify({ clientId: "14824", diagnoses: [{ icd10: "F99.99", type: "Additional" }] })]);
  const result = await smartCarePreflight(invalidCode);
  assert.equal(result.status, "catalog_no_match");
  assert.equal(result.icd10, "F99.99");
});

test("catalog readback stops when the scratch-verified mapping disappears", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: async () => ({ status: "listed", documents: [] }),
    fetch: async () => ({
      ok: true,
      text: async () => JSON.stringify([{ ...recordedMapping, SNOMEDCTCode: "18818009" }]),
    }),
  });
  const result = await smartCarePreflight(file);
  assert.equal(result.status, "catalog_ambiguous");
});

test("a matching draft remains blocked without independent validation", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: async input => {
      assert.equal(input.clientId, "14824");
      if (!input.documentId) return { status: "listed", documents: [draft] };
      assert.equal(input.documentId, draft.documentId);
      assert.deepEqual(structuredClone(input.diagnoses), diagnoses);
      return { status: "verified", document: draft, diagnoses };
    },
  });
  const result = await smartCarePreflight(file);
  assert.equal(result.status, "filing_blocked");
  assert.equal(result.matchingDocumentId, draft.documentId);
  assert.match(result.reason, /Unsigned validation/);
});

test("an ambiguous saved-draft list stops before an editor read", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: async input => {
      assert.equal(input.documentId, undefined);
      return { status: "listed", documents: [draft, { ...draft, documentId: "322" }] };
    },
  });
  const result = await smartCarePreflight(file);
  assert.equal(result.status, "draft_conflict");
  assert.deepEqual(structuredClone(result.documentIds), ["321", "322"]);
});

test("session loss after listing is reported as a session failure", async () => {
  const { smartCarePreflight } = loadScript("smartcare-preflight", {
    smartCareReadback: async input => input.documentId
      ? { status: "session_unavailable", reason: "SmartCare returned the sign-in page." }
      : { status: "listed", documents: [draft] },
  });
  const result = await smartCarePreflight(file);
  assert.equal(result.status, "session_unavailable");
});

test("a lost save response keeps the attempt record and blocks another write", async () => {
  const recorded = JSON.stringify({ baseline: "[]", inputHash: "previous input hash", pendingId: "23", awaiting: "save" });
  const { smartCareFile } = loadScript("smartcare-file", {
    smartCarePrepare: async () => ({ status: "prepared", clientId: "14824", diagnoses, documents: [], mappings: new Map() }),
    navigator: { locks: { request: async (_name, _options, callback) => callback({}) } },
    document: { querySelector: () => ({ value: "session context" }) },
    CurrentHistoryId: "2",
    globalBannerTabIndex: 2,
    ClientID: 14824,
    ApplicationLoggedInUserID: 1,
    location: new URL("https://example.com/AppleseedSmartcareTrain/BasePages/Application.aspx"),
    URL, TextEncoder, Uint8Array, crypto: webcrypto,
    localStorage: {
      getItem: () => recorded,
      setItem: () => assert.fail("The uncertain attempt must not be overwritten."),
      removeItem: () => assert.fail("The uncertain attempt must not be discarded."),
    },
    fetch: () => assert.fail("Do not write after a save with no confirmed outcome."),
  });
  const result = await smartCareFile(file);
  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /save request was sent without a confirmed outcome/);
});

test("readback rejects a document that was signed between the list and editor reads", async () => {
  const row = { cells: [null, null, null, { textContent: "In Progress" }, { textContent: "1" }] };
  const link = {
    title: "Diagnosis Document",
    closest: () => row,
    getAttribute: () => "OpenDocument(0, 978, 321, 0)",
  };
  const pages = {
    "List.aspx": {
      body: { textContent: "" },
      querySelector: () => null,
      getElementById: () => ({ querySelectorAll: () => [link] }),
    },
    "Documents.aspx": {
      body: { textContent: "" },
      querySelector(selector) {
        if (selector.includes("_Hidden_ClientId")) return { value: "14824" };
        if (!selector.includes("_HiddenFieldPageResponse")) return null;
        const info = { ObjectDocumentInformation: { DocumentId: 321, CurrentVersionStatusName: "Signed" } };
        return { value: `##STARTPAGERESPONSEVALUE##${JSON.stringify(info)}##ENDPAGERESPONSEVALUE##` };
      },
    },
  };
  const { smartCareReadback } = loadScript("smartcare-readback", {
    ClientID: 14824,
    CurrentClientName: "Test Client",
    CurrentHistoryId: 1,
    globalBannerTabIndex: 0,
    document: { querySelector: () => ({ value: "test context" }) },
    location: new URL("https://example.com/AppleseedSmartcareTrain/BasePages/Application.aspx"),
    URL,
    URLSearchParams,
    AbortSignal,
    DOMParser: class { parseFromString(html) { return pages[html.split(" ")[0]]; } },
    fetch: async url => {
      const name = url.pathname.split("/").at(-1);
      const body = name === "Documents.aspx" ? String.raw` \u003cDocumentId\u003e321\u003c/DocumentId\u003e` : "";
      return { url: url.href, status: 200, ok: true, text: async () => name + body };
    },
  });
  const result = await smartCareReadback({ clientId: "14824", documentId: "321", diagnoses });
  assert.equal(result.status, "readback_failed");
  assert.match(result.reason, /did not confirm the document is In Progress/);
});
