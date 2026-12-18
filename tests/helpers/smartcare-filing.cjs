const assert = require("node:assert/strict");
const { openTab, legacyApproval, metadata, documentGrid, editor, parseDiagnosisRow,
  receiptIdentity, stageReceipt, draftRevisionXml, pendingEditor, simulatedStorage } = require("./smartcare-browser.cjs");

const clientId = "14824";
const documentId = "91001";
const pendingId = "301";
const origin = "https://smartcare.example";
const diagnoses = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional" },
  { icd10: "Z59.00", type: "Provisional" },
];
const catalog = {
  "F33.1": { id: 69991, snomed: "16264901000119109" },
  "F41.1": { id: 70013, snomed: "191708009" },
  "Z59.00": { id: 74477, snomed: "105526001" },
};
const diagnosisFile = new File([JSON.stringify({ clientId, diagnoses })], "client-a.json", { type: "application/json" });

const chartContext = {
  ClientID: Number(clientId), CurrentClientName: "Training Client A",
  CurrentHistoryId: 7, globalBannerTabIndex: 2, ApplicationLoggedInUserID: 51,
};

function simulateSmartCare(t, { documents = [], pendingDraftId, beforeRequest = () => {}, afterRequest = () => {} } = {}) {
  const timeline = [];
  const saved = structuredClone(documents);
  const storage = new Map();
  const heldLocks = new Set();
  const filingTokens = new Map();
  const browser = openTab(t, {
    ...chartContext,
    localStorage: simulatedStorage(storage),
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
  }, { approval: legacyApproval });
  let grid;
  let pending = pendingDraftId ? { documentId: pendingDraftId, rows: [] } : undefined;

  function handleRequest(path, action, parameters, form, event) {
    if (path === "List.aspx") {
      if (action === "") {
        assert.match(parameters, new RegExp(`clientId=${clientId}\\^`));
        return documentGrid([]);
      }
      assert.equal(action, "FilterListPageData");
      assert.match(parameters, /#DateFilter=112#/);
      assert.match(parameters, /#currentPage=0#/);
      return metadata({ ClientId: Number(clientId) }) + documentGrid(saved) + "<script>dxo.pageCount=1;dxo.pageIndex=0;</script>";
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
      return stageReceipt(legacyApproval, clientId, "51", "7", action, {
        ObjectDocumentInformation: { DocumentId: 0, Author: "Training Operator" },
        PageDataSetXml: "<DataSetDocumentMaster><Documents><AuthorId>51</AuthorId></Documents></DataSetDocumentMaster>",
      });
    }
    if (path === "Detail.aspx" && action === "InsertCustomGrid") {
      assert.ok(grid);
      const { icd10, icd10Id, snomedCode, order, type, severity } = parseDiagnosisRow(browser, form);
      assert.equal(icd10Id, String(catalog[icd10].id));
      assert.equal(snomedCode, catalog[icd10].snomed);
      grid.push({ order, icd10, type, severity });
      return stageReceipt(legacyApproval, clientId, "51", "7", action, {
        DocumentVersionId: "-1", ICD10Code: icd10, DiagnosisOrder: order, DiagnosisTypeText: type, SeverityText: severity,
      });
    }
    if (path === "AjaxUnSavedChanges.aspx" && action === "Autosave") {
      assert.equal(form.get("UnsavedChangeId"), "0");
      assert.ok(grid.length);
      const token = form.get("CustomScreenFilters").split("=")[1];
      pending = { documentId: "0", rows: [...grid], token };
      return JSON.stringify({ ...receiptIdentity(legacyApproval, clientId, "51", "7", "Autosave"),
        UnsavedChangeId: Number(pendingId), DocumentId: 0, FilingAttempt: token, Error: "", DSXmlMergeError: "" });
    }
    if (path === "Documents.aspx" && action === "update") {
      assert.match(parameters, new RegExp(`^UnsavedChangeId=${pendingId}\\^documentId=0\\^`));
      assert.match(parameters, /\^checkForWarnings=1\^ActionSignOrComplete=true$/);
      assert.ok(pending);
      const token = pending.token;
      const ordered = pending.rows.sort((a, b) => a.order - b.order);
      const valid = ordered.every((row, index) => row.order === index + 1 && row.type && row.severity !== undefined);
      const rows = ordered.map(({ icd10, type, severity }) => ({ icd10, type, severity }));
      const id = String(Number(documentId) + saved.length);
      saved.push({ documentId: id, status: "In Progress", version: "1", rows });
      filingTokens.set(id, token);
      pending = undefined;
      event.validation = {
        ValidationInfoHTML: valid ? "" : "Invalid diagnosis rows.",
        WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
      };
      return metadata({
        ...receiptIdentity(legacyApproval, clientId, "51", "7", "update"),
        UnsavedChangeId: pendingId, FilingAttempt: token, DocumentId: id, DocumentVersion: "1",
        RequestProcessed: true, PageDataSetXml: draftRevisionXml(saved.at(-1)),
        ObjectDocumentInformation: { DocumentId: Number(id), CurrentVersionStatusName: "In Progress" },
        ...event.validation,
      });
    }
    if (path === "Documents.aspx" && action === "") {
      if (parameters.startsWith(`UnsavedChangeId=${pendingId}^`)) {
        return pendingEditor(pendingId, pending.rows, legacyApproval, clientId);
      }
      const id = parameters.match(/^DocumentId=(\d+)\^/)?.[1];
      assert.match(parameters, new RegExp(`\\^clientId=${clientId}\\^`));
      const item = saved.find(row => row.documentId === id);
      assert.ok(item, `Unknown saved document ${id}`);
      return editor({ ...item, diagnoses: item.rows }, clientId, {
        FilingAttempt: filingTokens.get(id), FilingOperatorId: "51", PageDataSetXml: draftRevisionXml(item),
      });
    }
    assert.fail(`Unexpected SmartCare request ${path} ${action}`);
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

module.exports = { clientId, documentId, pendingId, diagnoses, diagnosisFile, chartContext, simulateSmartCare };
