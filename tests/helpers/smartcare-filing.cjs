const assert = require("node:assert/strict");
const { openTab, legacyApproval, metadata, documentGrid, editor, parseDiagnosisRow,
  receiptIdentity, stageReceipt, draftRevisionXml, pendingEditor, simulatedStorage } = require("./smartcare-browser.cjs");

const defaultClientId = "14824";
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
const diagnosisFile = new File([JSON.stringify({ clientId: defaultClientId, diagnoses })], "client-a.json", { type: "application/json" });

const chartContext = {
  ClientID: Number(defaultClientId), CurrentClientName: "Training Client A",
  CurrentHistoryId: 7, globalBannerTabIndex: 2, ApplicationLoggedInUserID: 51,
};

function simulateSmartCare(t, { documents = [], pendingDraftId, pinned = false, clientId = defaultClientId, overlaySavedEditor = false,
  beforeRequest = () => {}, afterRequest = () => {}, rejectUpdate = () => false } = {}) {
  const timeline = [];
  const saved = structuredClone(documents);
  const storage = new Map();
  const heldLocks = new Set();
  const filingTokens = new Map();
  const browser = openTab(t, {
    ...chartContext,
    ClientID: Number(clientId),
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
        (path === "Documents.aspx" && (action === "" || action === "validatedocument")) ||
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
      const token = pinned && pending?.token ? `%23text%3DPsyrinFilingAttempt%3D${pending.token}` : "";
      const handler = `OpenUnsavedChangesDocument(0, 978, unescape('Diagnosis'), 0, unescape(''), ${clientId}, ${clientId}, ${pending?.documentId ?? "0"}, unescape(''), 0, ${pendingId}, ${pending?.documentId ?? "0"}, '', unescape('${token}'))`;
      return JSON.stringify(pending
        ? { UnsavedChangeId: Number(pendingId), UnsavedChangeHTML: `<a onclick="${handler}">Diagnosis Document</a>` }
        : { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
    }
    if (path === "Documents.aspx" && action === "new") {
      editorTarget = undefined;
      grid = [];
      return stageReceipt(legacyApproval, clientId, "51", "7", action, {
        ObjectDocumentInformation: { DocumentId: 0, Author: "Training Operator" },
        PageDataSetXml: "<DataSetDocumentMaster><Documents><AuthorId>51</AuthorId></Documents></DataSetDocumentMaster>",
      });
    }
    if (pinned && path === "Detail.aspx" && action === "DeleteCustomGrid") {
      const row = grid.findIndex(item => item.id === form.get("PrimaryKeyValue"));
      assert.notEqual(row, -1);
      grid.splice(row, 1);
      return metadata({ ErrorInfo: "" });
    }
    if (path === "Detail.aspx" && action === "InsertCustomGrid") {
      assert.ok(grid);
      const { icd10, icd10Id, snomedCode, order, type, severity } = parseDiagnosisRow(browser, form, editorTarget ?? "-1");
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
      pending = { documentId: editorTarget ?? "0", rows: [...grid], token };
      return JSON.stringify({ ...receiptIdentity(legacyApproval, clientId, "51", "7", "Autosave"),
        UnsavedChangeId: Number(pendingId), DocumentId: Number(pending.documentId), FilingAttempt: token, Error: "", DSXmlMergeError: "" });
    }
    if (path === "Documents.aspx" && action === "update") {
      assert.match(parameters, /\^checkForWarnings=1\^ActionSignOrComplete=true$/);
      const direct = pinned && parameters.startsWith("UnsavedChangeId=0^");
      let id, token, ordered;
      if (direct) {
        assert.equal(pending, undefined);
        id = parameters.match(/\^documentId=([1-9]\d*)\^/)?.[1];
        assert.equal(id, editorTarget);
        const data = JSON.parse(form.get("xmlString")).DataSetDocumentMaster;
        assert.equal(data.Documents.DocumentId, id);
        assert.equal(data.Documents.ClientId, clientId);
        assert.equal(data.DocumentVersions.DocumentVersionId, id);
        const codes = [data.DocumentDiagnosisCodes].flat();
        for (const row of codes) {
          assert.equal(row.DocumentVersionId, id);
          assert.match(row.DocumentDiagnosisCodeId, /^-?[1-9]\d*$/);
        }
        ordered = codes.filter(row => row.RecordDeleted !== "Y").map(row => ({
          icd10: row.ICD10Code, order: Number(row.DiagnosisOrder), type: row.DiagnosisTypeText,
          severity: typeof row.SeverityText === "string" ? row.SeverityText : "",
        })).sort((a, b) => a.order - b.order);
      } else {
        assert.ok(pending);
        assert.match(parameters, new RegExp(`^UnsavedChangeId=${pendingId}\\^documentId=${pending.documentId}\\^`));
        token = pending.token;
        ordered = pending.rows.sort((a, b) => a.order - b.order);
        id = pending.documentId === "0" ? String(Number(documentId) + saved.length) : pending.documentId;
      }
      const valid = ordered.every((row, index) => row.order === index + 1 && row.type && row.severity !== undefined);
      const rows = ordered.map(({ icd10, type, severity }) => ({ icd10, type, severity }));
      let document = saved.find(row => row.documentId === id);
      if (document) {
        assert.ok(pinned);
        document.rows = rows;
        document.modified = nextModification();
      } else {
        assert.equal(pending.documentId, "0");
        document = { documentId: id, status: "In Progress", version: "1", rows };
        saved.push(document);
        filingTokens.set(id, token);
      }
      pending = undefined;
      event.validation = {
        ValidationInfoHTML: valid && !rejectUpdate() ? "" : "Invalid diagnosis rows.",
        WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
      };
      return metadata({
        ...receiptIdentity(legacyApproval, clientId, "51", "7", "update"),
        UnsavedChangeId: direct ? "0" : pendingId, FilingAttempt: token, DocumentId: id, DocumentVersion: "1",
        RequestProcessed: true, PageDataSetXml: revisionXml(document),
        ObjectDocumentInformation: { DocumentId: Number(id), CurrentVersionStatusName: "In Progress" },
        ...event.validation,
      });
    }
    if (pinned && path === "Documents.aspx" && action === "validatedocument") {
      return metadata({
        ...receiptIdentity(legacyApproval, clientId, "51", "7", action), RequestProcessed: true, UnsavedChangeId: 0,
        ValidationInfoHTML: "", WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
      });
    }
    if (path === "Documents.aspx" && action === "") {
      if (parameters.startsWith(`UnsavedChangeId=${pendingId}^`)) {
        if (pinned) {
          const id = parameters.match(/\^DocumentId=(\d+)\^/)?.[1];
          assert.equal(id, pending.documentId);
          const item = pending.documentId === "0" ? { documentId: "0", status: "New", version: "1" } :
            saved.find(row => row.documentId === pending.documentId);
          grid = structuredClone(pending.rows);
          editorTarget = id === "0" ? undefined : id;
          return diagnosisEditor(item, grid, {
            ClientId: clientId, UnsavedChangeId: pendingId, ScreenWithUnsavedChanges: "Y", UnsavedConcurrency: "False",
          });
        }
        return pendingEditor(pendingId, pending.rows, legacyApproval, clientId);
      }
      const id = parameters.match(/^DocumentId=(\d+)\^/)?.[1];
      assert.match(parameters, new RegExp(`\\^clientId=${clientId}\\^`));
      const item = saved.find(row => row.documentId === id);
      assert.ok(item, `Unknown saved document ${id}`);
      if (pinned && overlaySavedEditor && pending?.documentId === id) {
        return diagnosisEditor(item, pending.rows, {
          ClientId: clientId, UnsavedChangeId: pendingId, ScreenWithUnsavedChanges: "Y", UnsavedConcurrency: "False",
        });
      }
      if (pinned) {
        editorTarget = id;
        grid = item.rows.map((row, index) => ({ ...row, order: index + 1, id: String(index + 1) }));
      }
      return diagnosisEditor(item, item.rows);
    }
    assert.fail(`Unexpected SmartCare request ${path} ${action}`);
  }

  let editorTarget;
  let modifications = 0;
  const nextModification = () => `2026-04-01T18:16:${String(++modifications).padStart(2, "0")}`;
  function revisionXml(document, rows = []) {
    if (!pinned) return draftRevisionXml(document);
    const codes = rows.map(row => `<DocumentDiagnosisCodes><DocumentDiagnosisCodeId>${row.id}</DocumentDiagnosisCodeId>
      <DocumentVersionId>${document.documentId}</DocumentVersionId><ICD10Code>${row.icd10}</ICD10Code>
      <ICD10CodeId>${catalog[row.icd10].id}</ICD10CodeId><SNOMEDCODE>${catalog[row.icd10].snomed}</SNOMEDCODE>
      <DiagnosisTypeText>${row.type}</DiagnosisTypeText><DiagnosisOrder>${row.order}</DiagnosisOrder>
      <SeverityText>${row.severity ?? ""}</SeverityText></DocumentDiagnosisCodes>`).join("");
    return draftRevisionXml(document).replace("<Documents>", `<Documents><AuthorId>51</AuthorId><ClientId>${clientId}</ClientId>`)
      .replace("</DataSetDocumentMaster>", `<DocumentDiagnosis><DocumentVersionId>${document.documentId}</DocumentVersionId></DocumentDiagnosis>${codes}</DataSetDocumentMaster>`);
  }

  function diagnosisEditor(item, rows, fields = {}) {
    return editor({ ...item, diagnoses: rows }, clientId, {
      ObjectDocumentInformation: { DocumentId: item.documentId, CurrentVersionStatusName: item.status, Author: "Training Operator" },
      FilingAttempt: filingTokens.get(item.documentId), FilingOperatorId: "51",
      PageDataSetXml: revisionXml(item, pinned ? grid : []), ...fields,
    });
  }

  return {
    browser,
    timeline,
    writes: () => timeline.filter(event => event.write).map(event => event.action),
    state: () => structuredClone({ documents: saved, pending }),
    editSaved(rows, { status, revision = false } = {}) {
      const document = saved[0];
      assert.ok(document, "File an unsigned document before simulating a clinician edit.");
      document.rows = rows.map(row => ({ ...row, severity: row.severity ?? "" }));
      if (status) document.status = status;
      if (revision) document.modified = nextModification();
    },
    addPending(rows, draftId = documentId) {
      assert.ok(!pending, "There is already a pending edit.");
      pending = { documentId: draftId, rows: rows.map((row, index) => ({ ...row, order: index + 1 })) };
    },
    discardPending(id) {
      assert.equal(id, pendingId);
      assert.ok(pending, "There is no pending item to discard.");
      pending = undefined;
    },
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

module.exports = { clientId: defaultClientId, documentId, pendingId, diagnoses, diagnosisFile, chartContext, simulateSmartCare };
