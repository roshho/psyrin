const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openTab, legacyApproval, documentGrid, editor, metadata } = require("./helpers/smartcare-browser.cjs");

const draft = { documentId: "321", status: "In Progress", version: "1" };
const diagnoses = [{ icd10: "F33.1", type: "Primary", severity: "Medium" }];
const clientId = "14824";
const file = new Blob([JSON.stringify({ clientId, diagnoses })]);
const recordedMapping = {
  ICD10Code: "F33.1*", ICD10CodeId: 69991, SNOMEDCTCode: "16264901000119109", SNOMEDCTCodeId: 194484,
  SNOMEDCTDescription: "Test SNOMED description", DSMDescription: "Test catalog description", Billable: "Y",
};

function browser(t, { documents = [], catalog = () => [recordedMapping], readEditor = () => editor({ ...draft, diagnoses }, clientId) } = {}) {
  const requests = [];
  const tab = openTab(t, {
    ClientID: clientId, CurrentClientName: "Test Client", ApplicationLoggedInUserID: "51",
    CurrentHistoryId: 1, globalBannerTabIndex: 0,
    fetch: async (url, options) => {
      const name = url.pathname.split("/").at(-1);
      requests.push(name);
      let body;
      switch (name) {
        case "List.aspx":
          body = documentGrid(documents) + metadata({ ClientId: clientId }) +
            "<script>dxo.pageCount=1;dxo.pageIndex=0;</script>";
          break;
        case "Documents.aspx":
          body = readEditor();
          break;
        case "ICDTenDiagnosisDocumentHandler.ashx":
          body = JSON.stringify(catalog(options));
          break;
        default:
          assert.fail(`Unexpected request ${name}`);
      }
      return { url: url.href, status: 200, text: async () => body };
    },
  }, { approval: legacyApproval });
  return { tab, requests };
}

test("invalid JSON and missing diagnoses stop before SmartCare readback", async t => {
  const { tab, requests } = browser(t);
  const invalidJson = await tab.smartCarePreflight(new Blob(["{"]));
  const emptyDiagnoses = await tab.smartCarePreflight(new Blob(['{"clientId":"14824","diagnoses":[]}']));
  assert.equal(invalidJson.status, "invalid_input");
  assert.equal(emptyDiagnoses.status, "invalid_input");
  assert.deepEqual(requests, []);
});

test("an empty list response leaves filing blocked", async t => {
  const { tab } = browser(t);
  const result = await tab.smartCarePreflight(file);
  assert.equal(result.status, "filing_blocked");
  assert.match(result.reason, /pending-edits check/);
});

test("an exact lookup with an empty catalog result rejects the code", async t => {
  const { tab } = browser(t, {
    catalog(options) {
      assert.match(options.body.get("requestParametersValues"), /\^SearchKeyWord=F99\.99$/);
      assert.equal(options.credentials, "same-origin");
      return [];
    },
  });
  const invalidCode = new Blob([JSON.stringify({ clientId, diagnoses: [{ icd10: "F99.99", type: "Additional" }] })]);
  const result = await tab.smartCarePreflight(invalidCode);
  assert.equal(result.status, "catalog_no_match");
  assert.equal(result.icd10, "F99.99");
});

test("catalog readback stops when the scratch-verified mapping disappears", async t => {
  const { tab } = browser(t, {
    catalog: () => [{ ...recordedMapping, SNOMEDCTCode: "18818009" }],
  });
  const result = await tab.smartCarePreflight(file);
  assert.equal(result.status, "catalog_ambiguous");
});

test("a matching draft remains blocked without independent validation", async t => {
  const { tab } = browser(t, { documents: [draft] });
  const result = await tab.smartCarePreflight(file);
  assert.equal(result.status, "filing_blocked");
  assert.equal(result.matchingDocumentId, draft.documentId);
  assert.match(result.reason, /Unsigned validation/);
});

test("an ambiguous saved-draft list stops before an editor read", async t => {
  const { tab, requests } = browser(t, { documents: [draft, { ...draft, documentId: "322" }] });
  const result = await tab.smartCarePreflight(file);
  assert.equal(result.status, "draft_conflict");
  assert.deepEqual(structuredClone(result.documentIds), ["321", "322"]);
  assert.ok(!requests.includes("Documents.aspx"));
});

test("session loss after listing is reported as a session failure", async t => {
  const { tab } = browser(t, {
    documents: [draft],
    readEditor: () => '<input type="password">',
  });
  const result = await tab.smartCarePreflight(file);
  assert.equal(result.status, "session_unavailable");
  assert.equal(result.operation, "document_editor");
});

test("readback rejects a document that was signed between the list and editor reads", async t => {
  const { tab } = browser(t, {
    documents: [draft],
    readEditor: () => editor({ ...draft, diagnoses, status: "Signed" }, clientId),
  });
  const result = await tab.smartCareReadback({ clientId, documentId: draft.documentId, diagnoses });
  assert.equal(result.status, "readback_failed");
  assert.match(result.reason, /did not confirm the document is In Progress/);
});
