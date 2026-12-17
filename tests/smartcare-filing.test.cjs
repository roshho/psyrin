const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { createContext, runInContext } = require("node:vm");

const clientId = "14824";
const documentId = "91001";
const pendingId = "301";
const origin = "https://smartcare.example";
const diagnoses = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional" },
  { icd10: "Z59.00", type: "Provisional" },
];
const expectedRows = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional", severity: "" },
  { icd10: "Z59.00", type: "Provisional", severity: "" },
];
const storedDocument = { documentId, status: "In Progress", version: "1" };
const catalog = {
  "F33.1": { id: 69991, snomed: "16264901000119109" },
  "F41.1": { id: 70013, snomed: "191708009" },
  "Z59.00": { id: 74477, snomed: "105526001" },
};
const diagnosisFile = new File([JSON.stringify({ clientId, diagnoses })], "client-a.json", { type: "application/json" });

function escapeMarkup(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function unescapeMarkup(value) {
  return value.replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
}

function attribute(markup, name) {
  const value = markup.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
  return value === undefined ? null : unescapeMarkup(value);
}

function tagText(markup, tag) {
  const value = markup.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`))?.[1];
  return value === undefined ? null : unescapeMarkup(value);
}

function metadata(value) {
  return `<input id="ctl00_HiddenFieldPageResponse" value="${escapeMarkup(
    `##STARTPAGERESPONSEVALUE##${JSON.stringify(value)}##ENDPAGERESPONSEVALUE##`,
  )}">`;
}

function tableRow(cells, attributes = "") {
  return `<tr${attributes}>${cells.map(cell => `<td>${cell}</td>`).join("")}</tr>`;
}

function rowCells(row) {
  return [...row.matchAll(/<td>(.*?)<\/td>/g)].map(([, textContent]) => ({ textContent }));
}

// Node supplies the HTTP types. This adapter implements the browser DOM operations
// used by the scripts on the SmartCare markup returned by this fixture.
class FixtureDOMParser {
  parseFromString(markup, mimeType) {
    if (mimeType === "application/xml") {
      const authorId = tagText(markup, "AuthorId");
      return { documentElement: {
        localName: markup.match(/^<(\w+)/)?.[1],
        children: [{ localName: "Documents", children: [{ localName: "AuthorId", textContent: authorId }] }],
        querySelector: selector => selector === "Documents > AuthorId" ? { textContent: authorId } : null,
        querySelectorAll: selector => selector === "DocumentDiagnosisCodes" ? [] : assert.fail(selector),
      } };
    }

    return {
      body: { textContent: markup.replace(/<[^>]*>/g, "") },
      querySelector(selector) {
        const inputs = markup.match(/<input\b[^>]*>/g) ?? [];
        const field = inputs.find(input => {
          const idMatch = selector.match(/^input\[id\$="([^"]+)"\]$/);
          if (idMatch) return attribute(input, "id")?.endsWith(idMatch[1]);
          if (selector.includes("Enter Username")) return attribute(input, "placeholder") === "Enter Username";
          if (selector.includes("Enter Password")) return attribute(input, "placeholder") === "Enter Password";
          return assert.fail(selector);
        });
        return field ? { value: attribute(field, "value") } : null;
      },
      getElementById(id) {
        if (!markup.includes(`id="${id}"`)) return null;
        return {
          querySelectorAll(selector) {
            assert.equal(selector, "span.GridLinks[title]");
            return [...markup.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => {
              const span = row.match(/<span class="GridLinks"[^>]*>/)?.[0];
              return {
                title: attribute(span, "title"),
                getAttribute: name => attribute(span, name),
                closest: () => ({ cells: rowCells(row) }),
              };
            });
          },
        };
      },
      querySelectorAll(selector) {
        if (selector === '[onclick^="OpenUnsavedChangesDocument("]') {
          return [...markup.matchAll(/<a onclick="OpenUnsavedChangesDocument\([^"]*">/g)]
            .map(([link]) => ({ getAttribute: name => attribute(link, name) }));
        }
        assert.match(selector, /_DiagnosisDocumentTabPage_.*_GridViewInsert_DXDataRow/);
        return [...markup.matchAll(/<tr id="[^"]*_DiagnosisDocumentTabPage_[^"]*_GridViewInsert_DXDataRow[^"]*">(.*?)<\/tr>/g)]
          .map(([, row]) => ({ cells: rowCells(row) }));
      },
    };
  }
}

class XmlElement {
  textContent = "";
  children = [];
  attributes = new Map();

  constructor(name) {
    this.name = name;
  }

  setAttributeNS(_namespace, field, value) {
    this.attributes.set(field, value);
  }

  appendChild(child) {
    this.children.push(child);
  }

  toString() {
    const attributes = [...this.attributes].map(([name, value]) => ` ${name}="${escapeMarkup(value)}"`).join("");
    return `<${this.name}${attributes}>${escapeMarkup(this.textContent)}${this.children.join("")}</${this.name}>`;
  }
}

function listMarkup(saved) {
  const rows = saved.map(item => tableRow([
    `<span class="GridLinks" title="Diagnosis Document" onclick="OpenDocument(0, 978, ${item.documentId}, 0)">Diagnosis Document</span>`,
    "", "", item.status, item.version,
  ]));
  return `<table id="GridViewDocumentListRadGrid">${rows.join("")}</table>`;
}

function editorMarkup(saved) {
  const rows = saved.rows.map((row, index) => tableRow(
    ["", "", "", "", row.icd10, "", "", "", "", row.type, row.severity],
    ` id="ctl00_DiagnosisDocumentTabPage_0_GridViewInsert_DXDataRow${index}"`,
  )).join("");
  return metadata({ ObjectDocumentInformation: { DocumentId: Number(saved.documentId), CurrentVersionStatusName: saved.status } }) +
    `<input id="ctl00_Hidden_ClientId" value="${clientId}"><table>${rows}</table>` +
    String.raw`<script>var currentDocument = "\u003cDocumentId\u003e${saved.documentId}\u003c/DocumentId\u003e";</script>`;
}

function simulateSmartCare({ documents = [], pendingDraftId, beforeRequest = () => {}, afterRequest = () => {} } = {}) {
  const timeline = [];
  const saved = structuredClone(documents);
  const storage = new Map();
  const heldLocks = new Set();
  const browser = createContext({
    location: new URL(`${origin}/AppleseedSmartcareTrain/BasePages/Application.aspx`),
    URL, URLSearchParams, AbortSignal, TextEncoder, Uint8Array, Blob, crypto: webcrypto,
    ClientID: Number(clientId), CurrentClientName: "Training Client A",
    CurrentHistoryId: 7, globalBannerTabIndex: 2, ApplicationLoggedInUserID: 51,
    document: {
      querySelector: selector => ({
        "#BrowserWindowTimeStamp": { value: "session-1" },
        "#ctl00_hiddenFieldHistoryXML": { value: "<History />" },
      })[selector] ?? null,
      implementation: {
        createDocument: (_namespace, root) => ({
          documentElement: new XmlElement(root),
          createElement: name => new XmlElement(name),
        }),
      },
    },
    DOMParser: FixtureDOMParser,
    XMLSerializer: class { serializeToString(node) { return String(node.documentElement); } },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    navigator: {
      locks: {
        async request(name, { ifAvailable }, callback) {
          assert.equal(ifAvailable, true);
          if (heldLocks.has(name)) return callback(null);
          heldLocks.add(name);
          try {
            return await callback({ name });
          } finally {
            heldLocks.delete(name);
          }
        },
      },
    },
    fetch: async (url, options) => {
      const request = new Request(url, options);
      const address = new URL(request.url);
      const form = new URLSearchParams(await request.text());
      const parameters = form.get("requestParametersValues") ?? "";
      const path = address.pathname.split("/").at(-1);
      const action = address.searchParams.get("FunctionName") || form.get("action");
      const read = path === "List.aspx" || path === "ICDTenDiagnosisDocumentHandler.ashx" ||
        (path === "Documents.aspx" && action === "") ||
        (path === "AjaxUnSavedChanges.aspx" && action === "GetUnsavedChangesList");
      const event = { path, action, write: !read };
      timeline.push(event);
      assert.equal(address.origin, origin);
      assert.equal(request.method, "POST");
      assert.equal(request.credentials, "same-origin");
      assert.equal(request.headers.get("X-Requested-With"), "XMLHttpRequest");
      const injected = await beforeRequest(event, browser);
      const body = injected ?? handleRequest(path, action, parameters, form, event);
      await afterRequest(event, browser);
      const response = new Response(body);
      Object.defineProperty(response, "url", { value: request.url });
      return response;
    },
  });
  let grid;
  let pending = pendingDraftId ? { documentId: pendingDraftId, rows: [] } : undefined;

  function handleRequest(path, action, parameters, form, event) {
    if (path === "List.aspx") {
      if (action === "") {
        assert.match(parameters, new RegExp(`clientId=${clientId}\\^`));
        return listMarkup([]);
      }
      assert.equal(action, "FilterListPageData");
      assert.match(parameters, /#DateFilter=112#/);
      assert.match(parameters, /#currentPage=0#/);
      return metadata({ ClientId: Number(clientId) }) + listMarkup(saved) + "<script>dxo.pageCount=1;dxo.pageIndex=0;</script>";
    }
    if (path === "ICDTenDiagnosisDocumentHandler.ashx") {
      const code = parameters.match(/\^SearchKeyWord=(.+)$/)?.[1];
      assert.ok(catalog[code], `Unexpected catalog search for ${code}`);
      return JSON.stringify([{
        ICD10Code: `${code}*`, ICD10CodeId: catalog[code].id, SNOMEDCTCode: catalog[code].snomed,
        SNOMEDCTCodeId: catalog[code].id + 1, SNOMEDCTDescription: "Test catalog mapping",
        DSMDescription: "Test diagnosis description", Billable: "Y",
      }]);
    }
    if (path === "AjaxUnSavedChanges.aspx" && action === "GetUnsavedChangesList") {
      const handler = `OpenUnsavedChangesDocument(0, 978, unescape('Diagnosis'), 0, unescape(''), ${clientId}, ${clientId}, ${pending?.documentId ?? "0"}, unescape(''), 0, ${pendingId}, 0)`;
      return JSON.stringify(pending
        ? { UnsavedChangeId: Number(pendingId), UnsavedChangeHTML: `<a onclick="${handler}">Diagnosis Document</a>` }
        : { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
    }
    if (path === "Documents.aspx" && action === "new") {
      grid = [];
      return metadata({
        ClientId: Number(clientId),
        ObjectDocumentInformation: { DocumentId: 0, Author: "Training Operator" },
        PageDataSetXml: "<DataSetDocumentMaster><Documents><AuthorId>51</AuthorId></Documents></DataSetDocumentMaster>",
      });
    }
    if (path === "Detail.aspx" && action === "InsertCustomGrid") {
      assert.ok(grid);
      const xml = form.get("xmlstring");
      const icd10 = tagText(xml, "ICD10Code");
      assert.equal(tagText(xml, "ICD10CodeId"), String(catalog[icd10].id));
      assert.equal(tagText(xml, "SNOMEDCODE"), catalog[icd10].snomed);
      const type = { 140: "Primary", 141: "Provisional", 142: "Additional" }[tagText(xml, "DiagnosisType")];
      const severityId = tagText(xml, "Severity");
      const severity = severityId ? { 150: "Low", 151: "Medium", 152: "High" }[severityId] : "";
      grid.push({ order: Number(tagText(xml, "DiagnosisOrder")), icd10, type, severity });
      return metadata({ ErrorInfo: "" }) + `<span>${icd10}</span>`;
    }
    if (path === "AjaxUnSavedChanges.aspx" && action === "Autosave") {
      assert.equal(form.get("UnsavedChangeId"), "0");
      assert.ok(grid.length);
      pending = { documentId: "0", rows: [...grid] };
      return JSON.stringify({ UnsavedChangeId: Number(pendingId), Error: "", DSXmlMergeError: "" });
    }
    if (path === "Documents.aspx" && action === "update") {
      assert.match(parameters, new RegExp(`^UnsavedChangeId=${pendingId}\\^documentId=0\\^`));
      assert.match(parameters, /\^checkForWarnings=1\^ActionSignOrComplete=true$/);
      assert.ok(pending);
      const ordered = pending.rows.sort((a, b) => a.order - b.order);
      const valid = ordered.every((row, index) => row.order === index + 1 && row.type && row.severity !== undefined);
      const rows = ordered.map(({ icd10, type, severity }) => ({ icd10, type, severity }));
      const id = String(Number(documentId) + saved.length);
      saved.push({ documentId: id, status: "In Progress", version: "1", rows });
      pending = undefined;
      event.validation = {
        ValidationInfoHTML: valid ? "" : "Invalid diagnosis rows.",
        WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
      };
      return metadata({
        ClientId: Number(clientId),
        ObjectDocumentInformation: { DocumentId: Number(id), CurrentVersionStatusName: "In Progress" },
        ...event.validation,
      });
    }
    if (path === "Documents.aspx" && action === "") {
      const id = parameters.match(/^DocumentId=(\d+)\^/)?.[1];
      assert.match(parameters, new RegExp(`\\^clientId=${clientId}\\^`));
      const item = saved.find(row => row.documentId === id);
      assert.ok(item, `Unknown saved document ${id}`);
      return editorMarkup(item);
    }
    assert.fail(`Unexpected SmartCare request ${path} ${action}`);
  }

  for (const script of ["smartcare-readback", "smartcare-preflight", "smartcare-file"]) {
    runInContext(readFileSync(join(__dirname, "../dist", `${script}.js`), "utf8"), browser);
  }

  return {
    browser,
    timeline,
    writes: () => timeline.filter(event => event.write).map(event => event.action),
    list: async () => structuredClone(await browser.smartCareReadback({ clientId, allDates: true })),
    read: async (id = documentId) => structuredClone(await browser.smartCareReadback({
      clientId, documentId: id, allDates: true, diagnoses,
    })),
    pending: async () => {
      const url = new URL("../AjaxUnSavedChanges.aspx?FunctionName=GetUnsavedChangesList", browser.location);
      const response = await browser.fetch(url, {
        method: "POST", credentials: "same-origin", headers: { "X-Requested-With": "XMLHttpRequest" },
      });
      return response.json();
    },
  };
}

test("client A gets one validated unsigned Diagnosis Document and an identical rerun keeps it", async () => {
  const smartCare = simulateSmartCare();
  assert.deepEqual(await smartCare.list(), { status: "listed", clientId, documents: [] });

  const filed = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.deepEqual(structuredClone(filed), { status: "filed", clientId, documentId });
  const save = smartCare.timeline.find(event => event.action === "update");
  assert.deepEqual(save.validation, { ValidationInfoHTML: "", WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "" });
  const afterSave = smartCare.timeline.slice(smartCare.timeline.indexOf(save) + 1);
  assert.ok(afterSave.some(event => event.path === "Documents.aspx" && event.action === ""),
    "filing independently reads the saved document before reporting success");
  const expectedRead = { status: "verified", clientId, document: storedDocument, diagnoses: expectedRows };
  assert.deepEqual(await smartCare.read(), expectedRead);
  const firstList = await smartCare.list();
  assert.deepEqual(firstList.documents, [storedDocument]);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });

  const rerunStart = smartCare.timeline.length;
  const repeated = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.deepEqual(structuredClone(repeated), { status: "already_filed", clientId, documentId });
  const rerun = smartCare.timeline.slice(rerunStart);
  assert.ok(rerun.some(event => event.path === "Documents.aspx" && event.action === ""),
    "the rerun independently reads the saved document again");
  assert.deepEqual(rerun.filter(event => event.write), []);
  assert.deepEqual(await smartCare.list(), firstList);
  assert.deepEqual(await smartCare.read(), expectedRead);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
});

test("an existing exact draft without attributable validation blocks filing and stays intact", async () => {
  const smartCare = simulateSmartCare({ documents: [{ ...storedDocument, rows: expectedRows }] });

  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "filing_blocked");
  assert.equal(result.clientId, clientId);
  assert.equal(result.matchingDocumentId, documentId);
  assert.ok(smartCare.timeline.some(event => event.action === "GetUnsavedChangesList"));
  assert.match(result.reason, /unsigned validation evidence/i);
  assert.deepEqual(smartCare.writes(), []);
  assert.deepEqual((await smartCare.list()).documents, [storedDocument]);
  assert.deepEqual(await smartCare.read(), {
    status: "verified", clientId, document: storedDocument, diagnoses: expectedRows,
  });
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
});

test("filing reports and preserves pending work on an existing exact draft", async () => {
  const smartCare = simulateSmartCare({
    documents: [{ ...storedDocument, rows: expectedRows }], pendingDraftId: documentId,
  });
  const startingPending = await smartCare.pending();
  assert.equal(startingPending.UnsavedChangeId, Number(pendingId));

  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "filing_blocked");
  assert.equal(result.clientId, clientId);
  assert.equal(result.matchingDocumentId, documentId);
  assert.match(result.reason, /pending work/i);
  assert.deepEqual(await smartCare.pending(), startingPending);
  assert.deepEqual((await smartCare.list()).documents, [storedDocument]);
  assert.deepEqual((await smartCare.read()).diagnoses, expectedRows);
  assert.deepEqual(smartCare.writes(), []);
});

test("an existing draft with the requested rows in a different order conflicts and stays intact", async () => {
  const differentRows = [expectedRows[0], expectedRows[2], expectedRows[1]];
  const smartCare = simulateSmartCare({ documents: [{ ...storedDocument, rows: differentRows }] });

  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "draft_conflict");
  assert.equal(result.clientId, clientId);
  assert.deepEqual(structuredClone(result.documentIds), [documentId]);
  assert.deepEqual((await smartCare.list()).documents, [storedDocument]);
  assert.deepEqual((await smartCare.read()).diagnoses, differentRows);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
  assert.deepEqual(smartCare.writes(), []);
});

test("multiple In Progress drafts conflict even when one matches and both stay intact", async () => {
  const otherDraft = { ...storedDocument, documentId: "91002" };
  const otherRows = [expectedRows[0]];
  const smartCare = simulateSmartCare({ documents: [
    { ...storedDocument, rows: expectedRows }, { ...otherDraft, rows: otherRows },
  ] });

  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "draft_conflict");
  assert.equal(result.clientId, clientId);
  assert.deepEqual(structuredClone(result.documentIds), [documentId, otherDraft.documentId]);
  assert.deepEqual((await smartCare.list()).documents, [storedDocument, otherDraft]);
  assert.deepEqual((await smartCare.read()).diagnoses, expectedRows);
  assert.deepEqual((await smartCare.read(otherDraft.documentId)).diagnoses, otherRows);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
  assert.deepEqual(smartCare.writes(), []);
});

test("malformed JSON and an empty diagnosis list are rejected without a SmartCare request", async () => {
  const { browser, timeline } = simulateSmartCare();
  const malformed = await browser.smartCareFile(new Blob(["{"]));
  const empty = await browser.smartCareFile(new Blob([JSON.stringify({ clientId, diagnoses: [] })]));
  assert.equal(malformed.status, "invalid_input");
  assert.match(malformed.reason, /readable JSON/);
  assert.equal(empty.status, "invalid_input");
  assert.match(empty.reason, /at least one diagnosis/);
  assert.deepEqual(timeline, []);
});

test("cancelling the file picker returns input_cancelled without a SmartCare request", async () => {
  const { browser, timeline } = simulateSmartCare();
  browser.document.createElement = name => {
    assert.equal(name, "input");
    const picker = new EventTarget();
    picker.showPicker = () => {
      assert.equal(picker.type, "file");
      picker.dispatchEvent(new Event("cancel"));
    };
    return picker;
  };

  assert.equal((await browser.smartCareFile()).status, "input_cancelled");
  assert.deepEqual(timeline, []);
});

test("filing on a different open chart stops before requesting SmartCare", async () => {
  const { browser, timeline } = simulateSmartCare();
  browser.ClientID = 14815;
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "wrong_client");
  assert.equal(result.clientId, clientId);
  assert.deepEqual(timeline, []);
});

test("an open chart that becomes stale during the Documents read stops the filing", async () => {
  const { browser, writes } = simulateSmartCare({
    afterRequest(event, context) {
      if (event.path === "List.aspx") context.CurrentHistoryId += 1;
    },
  });
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "wrong_client");
  assert.match(result.reason, /chart changed during readback/);
  assert.deepEqual(writes(), []);
});

test("filing without a signed-in browser context stops before requesting SmartCare", async () => {
  const { browser, timeline } = simulateSmartCare();
  browser.document.querySelector = () => null;
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "session_unavailable");
  assert.deepEqual(timeline, []);
});

test("SmartCare's active-session warning stops the filing without a write", async () => {
  const { browser, writes } = simulateSmartCare({
    beforeRequest: () => "<p>There may be another session that is active.</p>",
  });
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "session_unavailable");
  assert.match(result.reason, /active-session warning/);
  assert.deepEqual(writes(), []);
});

test("an operator change during catalog lookup stops before any SmartCare write", async () => {
  const { browser, writes } = simulateSmartCare({
    afterRequest(event, context) {
      if (event.path === "ICDTenDiagnosisDocumentHandler.ashx") context.ApplicationLoggedInUserID = 52;
    },
  });
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "session_unavailable");
  assert.equal(result.clientId, clientId);
  assert.deepEqual(writes(), []);
});

test("an overlapping run on the same chart cannot start another draft", { timeout: 5000 }, async () => {
  const started = Promise.withResolvers();
  const continueFiling = Promise.withResolvers();
  const smartCare = simulateSmartCare({
    async beforeRequest(event) {
      if (event.action === "new") {
        started.resolve();
        await continueFiling.promise;
      }
    },
  });
  const first = smartCare.browser.smartCareFile(diagnosisFile);
  try {
    await Promise.race([started.promise, first.then(result => assert.fail(JSON.stringify(result)))]);
    const second = await smartCare.browser.smartCareFile(diagnosisFile);
    assert.equal(second.status, "preflight_failed");
    assert.match(second.reason, /Another filing is running for this chart/);
    assert.deepEqual(smartCare.writes(), ["new"]);
  } finally {
    continueFiling.resolve();
  }
  assert.equal((await first).status, "filed");
  assert.deepEqual((await smartCare.list()).documents, [storedDocument]);
});

test("switching charts after a grid write stops further writes and requires recovery", async () => {
  const smartCare = simulateSmartCare({
    afterRequest(event, context) {
      if (event.action === "InsertCustomGrid") context.ClientID = 14815;
    },
  });
  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "recovery_required");
  assert.equal(result.clientId, clientId);
  assert.match(result.reason, /session, chart, or active page changed/);
  assert.deepEqual(smartCare.writes(), ["new", "InsertCustomGrid"]);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
});

test("losing the session after SmartCare retains an autosave stops the save and requires recovery", async () => {
  const smartCare = simulateSmartCare({
    afterRequest(event, context) {
      if (event.action === "Autosave") context.document.querySelector = () => null;
    },
  });
  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "recovery_required");
  assert.equal(result.clientId, clientId);
  assert.match(result.reason, /session, chart, or active page changed/);
  assert.deepEqual(smartCare.writes(), ["new", "InsertCustomGrid", "InsertCustomGrid", "InsertCustomGrid", "Autosave"]);
  const pending = await smartCare.pending();
  assert.equal(pending.UnsavedChangeId, Number(pendingId));
  assert.match(pending.UnsavedChangeHTML, /OpenUnsavedChangesDocument/);
});
