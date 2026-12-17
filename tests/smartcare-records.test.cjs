const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const standardRows = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional" },
  { icd10: "Z59.00", type: "Provisional" },
];
const storedStandardRows = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional", severity: "" },
  { icd10: "Z59.00", type: "Provisional", severity: "" },
];
const chartDiagnosis = { icd10: "F43.23", type: "Primary", severity: "" };
const location = new URL("https://smartcare.example/AppleseedSmartcareTrain/BasePages/Application.aspx");
const scripts = ["readback", "preflight", "file"].map(name => {
  const filename = resolve(__dirname, `../dist/smartcare-${name}.js`);
  return new vm.Script(readFileSync(filename, "utf8"), { filename });
});

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function hiddenInput(id, value) {
  return `<input type="hidden" id="${id}" value="${escapeHtml(value)}">`;
}

function metadata(data) {
  return hiddenInput("ctl00_HiddenFieldPageResponse",
    `##STARTPAGERESPONSEVALUE##${JSON.stringify(data)}##ENDPAGERESPONSEVALUE##`);
}

function documentGrid(documents) {
  const rows = documents.map(({ documentId, status, version, name = "Diagnosis Document" }) => {
    const screen = name === "Diagnosis Document" ? 978 : 100;
    return `<tr><td></td><td><span class="GridLinks" title="${name}"
      onclick="OpenDocument(0, ${screen}, ${documentId}, 0)">${name}</span></td>
      <td></td><td>${status}</td><td>${version}</td></tr>`;
  });
  return `<table id="GridViewDocumentListRadGrid">${rows.join("")}</table>`;
}

function pendingEntry({ id, clientId, documentId, screen = "978", html }) {
  return html ?? `<a href="#" onclick="OpenUnsavedChangesDocument(0,${screen},unescape('Training%20draft'),0,
    unescape('Training%20Client'),${clientId},${clientId},${documentId},unescape('Diagnosis%20Document'),0,${id},0)">
    Training draft</a>`.replaceAll("\n", " ");
}

function editor(document, clientId) {
  const rows = document.diagnoses.map(({ icd10, type, severity }, index) =>
    `<tr id="ctl00_DiagnosisDocumentTabPage_GridViewInsert_DXDataRow${index}">
      <td></td><td></td><td></td><td>${index + 1}</td><td>${icd10}</td><td></td>
      <td></td><td></td><td></td><td>${type}</td><td>${severity}</td></tr>`);
  return hiddenInput("ctl00_Hidden_ClientId", clientId) + metadata({
    ObjectDocumentInformation: { DocumentId: document.documentId, CurrentVersionStatusName: document.status },
  }) + `<script>var doc = "${String.raw`\u003cDocumentId\u003e`}${document.documentId}${String.raw`\u003c/DocumentId\u003e`}";</script>
    <table>${rows.join("")}</table>`;
}

function simulateSmartCare(t, {
  clientId,
  saved = [],
  pending = [],
  chartDiagnoses = [],
  copiedRowId = "-2",
  nextDocumentId = "346620",
  catalogOverrides = {},
  pendingAfterAutosave = [],
  changeResponse = (_request, html) => html,
}) {
  const browser = new JSDOM(hiddenInput("ctl00_hiddenFieldHistoryXML", "<History/>") +
    hiddenInput("BrowserWindowTimeStamp", "training-tab"), { url: location.href }).window;
  t.after(() => browser.close());
  const state = structuredClone({ saved, pending, chartDiagnoses });
  const reads = [];
  const writes = [];
  let gridRows = [];
  const context = vm.createContext({
    location, URL, URLSearchParams, AbortSignal, Blob, TextEncoder, crypto: webcrypto,
    document: browser.document, DOMParser: browser.DOMParser, XMLSerializer: browser.XMLSerializer,
    ClientID: clientId, CurrentClientName: "Training Client", CurrentHistoryId: 2, globalBannerTabIndex: 0,
    ApplicationLoggedInUserID: 1, localStorage: browser.localStorage,
    navigator: { locks: { request: async (name, { ifAvailable }, file) => {
      assert.equal(name, `smartcare-filing:${clientId}`);
      assert.equal(ifAvailable, true);
      return file({ name });
    } } },
    fetch: async (url, request) => {
      assert.equal(url.origin, location.origin);
      assert.equal(request.method, "POST");
      assert.equal(request.credentials, "same-origin");
      assert.equal(request.headers["X-Requested-With"], "XMLHttpRequest");
      const path = url.pathname.split("/").at(-1);
      const action = request.body.get("action");
      const fn = url.searchParams.get("FunctionName");
      const parameters = request.body.get("requestParametersValues") ?? "";
      const reply = (kind, html, details = {}) => {
        const read = { kind, ...details };
        reads.push(read);
        return response(changeResponse(read, html));
      };
      function response(html) {
        const result = new Response(html);
        Object.defineProperty(result, "url", { value: url.href });
        return result;
      }

      if (path === "List.aspx") {
        assert.equal(url.searchParams.get("scId"), "5");
        if (action !== "FilterListPageData") {
          assert.match(parameters, new RegExp(`\\^clientId=${clientId}\\^`));
          return reply("default list", documentGrid(state.saved.filter(doc => !doc.older)));
        }
        assert.match(parameters, /#DateFilter=112#/);
        const page = Number(parameters.match(/#currentPage=(\d+)#/)?.[1]);
        assert.ok(Number.isSafeInteger(page) && page >= 0);
        const pageSize = 2;
        const count = Math.max(1, Math.ceil(state.saved.length / pageSize));
        assert.ok(page < count);
        return reply("all-date list", documentGrid(state.saved.slice(page * pageSize, (page + 1) * pageSize)) +
          metadata({ ClientId: clientId }) + `<script>dxo.pageCount=${count};dxo.pageIndex=${page};</script>`, { page });
      }

      if (path === "ICDTenDiagnosisDocumentHandler.ashx") {
        const icd10 = parameters.match(/\^SearchType=ICDCode\^SearchKeyWord=([^\^]+)$/)?.[1];
        assert.ok(icd10);
        return reply("catalog", JSON.stringify(catalogOverrides[icd10] ?? catalog[icd10] ?? []), { icd10 });
      }

      if (path === "AjaxUnSavedChanges.aspx" && fn === "GetUnsavedChangesList") {
        return reply("pending list", JSON.stringify({
          Error: "", UnsavedChangeId: 0, UnsavedChangeHTML: state.pending.map(pendingEntry).join(""),
        }));
      }

      if (path === "Documents.aspx" && !action) {
        const documentId = parameters.match(/^DocumentId=(\d+)\^MoreDetail=N\^/)?.[1];
        assert.match(parameters, new RegExp(`\\^clientId=${clientId}\\^`));
        const stored = state.saved.find(doc => doc.documentId === documentId);
        assert.ok(stored);
        return reply("editor", editor(stored, clientId), { documentId });
      }

      const write = { path, action: action ?? fn };
      writes.push(write);
      if (path === "Documents.aspx") {
        assert.equal(url.searchParams.get("scId"), "978");
        if (action === "new") {
          gridRows = state.chartDiagnoses.map((row, idx) => ({
            ...row, rowId: copiedRowId, order: idx + 1,
          }));
          const copied = gridRows.map(row => `<DocumentDiagnosisCodes>
            <DocumentDiagnosisCodeId>${row.rowId}</DocumentDiagnosisCodeId>
            <DocumentVersionId>-1</DocumentVersionId><ICD10Code>${row.icd10}</ICD10Code>
          </DocumentDiagnosisCodes>`).join("");
          return response(metadata({
            ClientId: clientId,
            ObjectDocumentInformation: { DocumentId: 0, Author: "Training User" },
            PageDataSetXml: `<DataSetDocumentMaster><Documents><AuthorId>1</AuthorId></Documents>
              ${copied}</DataSetDocumentMaster>`,
          }));
        }
        if (action === "update") {
          const target = Object.fromEntries(parameters.split("^").map(entry => entry.split("=")));
          write.documentId = target.documentId;
          write.validationRequested = target.ActionSignOrComplete === "true";
          assert.equal(write.documentId, "0");
          assert.equal(write.validationRequested, true);
          const pendingIndex = state.pending.findIndex(item => item.id === target.UnsavedChangeId &&
            item.clientId === clientId && item.documentId === "0");
          assert.notEqual(pendingIndex, -1);
          const rows = state.pending[pendingIndex].diagnoses;
          assert.deepEqual(rows.map(row => row.order), [1, 2, 3]);
          const document = {
            documentId: nextDocumentId, version: "1", status: "In Progress",
            diagnoses: rows.map(({ icd10, type, severity }) => ({ icd10, type, severity })),
          };
          state.saved.unshift(document);
          state.pending.splice(pendingIndex, 1);
          return response(metadata({
            ClientId: clientId,
            ObjectDocumentInformation: { DocumentId: document.documentId, CurrentVersionStatusName: document.status },
            ValidationInfoHTML: "", WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
          }));
        }
      }

      if (path === "Detail.aspx" && action === "DeleteCustomGrid") {
        assert.equal(request.body.get("PrimaryKey"), "DocumentDiagnosisCodeId");
        write.rowId = request.body.get("PrimaryKeyValue");
        const index = gridRows.findIndex(row => row.rowId === write.rowId);
        assert.notEqual(index, -1);
        gridRows.splice(index, 1);
        return response(metadata({ ErrorInfo: "" }));
      }

      if (path === "Detail.aspx" && action === "InsertCustomGrid") {
        const input = new browser.DOMParser().parseFromString(request.body.get("xmlstring"), "text/xml");
        const field = name => input.querySelector(`DocumentDiagnosisCodes > ${name}`).textContent;
        assert.equal(field("DocumentVersionId"), "-1");
        assert.equal(field("PushToClientClinicalProblem"), "N");
        if (field("ICD10Code") === "F33.1") {
          assert.equal(field("ICD10CodeId"), "69991");
          assert.equal(field("SNOMEDCODE"), "16264901000119109");
        }
        const types = { 140: "Primary", 142: "Additional", 141: "Provisional" };
        const severities = { 151: "Medium", "": "" };
        const row = {
          icd10: field("ICD10Code"), type: types[field("DiagnosisType")],
          severity: severities[field("Severity")], order: Number(field("DiagnosisOrder")),
        };
        gridRows.push(row);
        return response(metadata({ ErrorInfo: "" }) + `<div>${row.icd10}</div>`);
      }

      if (path === "AjaxUnSavedChanges.aspx" && fn === "Autosave") {
        assert.equal(url.searchParams.get("KeyFieldValue"), "0");
        assert.equal(request.body.get("UnsavedChangeId"), "0");
        const id = "223";
        state.pending.push({ id, clientId, documentId: "0", diagnoses: structuredClone(gridRows) },
          ...structuredClone(pendingAfterAutosave));
        return response(JSON.stringify({ UnsavedChangeId: Number(id), Error: "", DSXmlMergeError: "" }));
      }

      assert.fail(`Unexpected write to ${path} (${action ?? fn})`);
    },
  });
  for (const script of scripts) script.runInContext(context);
  return {
    file(diagnoses = standardRows) {
      return context.smartCareFile(new Blob([JSON.stringify({ clientId, diagnoses })]));
    },
    read: (input = {}) => context.smartCareReadback({ clientId, allDates: true, ...input }),
    reads,
    writes,
    records: () => structuredClone(state),
    journal: () => Object.entries(browser.localStorage),
    editSavedDocument(documentId, changes) {
      const document = state.saved.find(item => item.documentId === documentId);
      assert.ok(document);
      Object.assign(document, structuredClone(changes));
    },
    addPending(item) {
      state.pending.push(structuredClone(item));
    },
  };
}

function mapping(ICD10Code, ICD10CodeId, SNOMEDCTCode, SNOMEDCTCodeId) {
  return {
    ICD10Code, ICD10CodeId, SNOMEDCTCode, SNOMEDCTCodeId,
    SNOMEDCTDescription: "Training catalog description", DSMDescription: "Training diagnosis", Billable: "Y",
  };
}

const catalog = {
  "F33.1": [mapping("F33.1", 49001, "18818009", 910), mapping("F33.1*", 69991, "16264901000119109", 911)],
  "F41.1": [mapping("F41.1", 70013, "191708009", 912)],
  "Z59.00": [mapping("Z59.00", 74477, "105526001", 913)],
};

const laterDraft = {
  documentId: "301", status: "In Progress", version: "1", older: true,
  diagnoses: [chartDiagnosis],
};
const earlierDocuments = [
  { documentId: "303", status: "Signed", version: "1", name: "Progress Note" },
  { documentId: "302", status: "Signed", version: "1", name: "Progress Note" },
];

test("B files only the requested rows and preserves the chart diagnosis", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838", saved: earlierDocuments, chartDiagnoses: [chartDiagnosis],
  });

  const result = await chart.file();

  assert.deepEqual(structuredClone(result), { status: "filed", clientId: "14838", documentId: "346620" });
  assert.ok(chart.reads.some(read => read.kind === "editor" && read.documentId === "346620"));
  const stored = await chart.read({ documentId: "346620" });
  assert.deepEqual(structuredClone(stored), {
    status: "read", clientId: "14838",
    document: { documentId: "346620", status: "In Progress", version: "1" },
    diagnoses: storedStandardRows,
  });
  assert.deepEqual(chart.records().chartDiagnoses, [chartDiagnosis]);
  assert.deepEqual(chart.records().pending, []);
  assert.deepEqual(chart.writes.filter(write => write.action === "DeleteCustomGrid"), [
    { path: "Detail.aspx", action: "DeleteCustomGrid", rowId: "-2" },
  ]);
});

test("B preserves a differing draft on a later all-date page outside the default Documents view", async t => {
  const chart = simulateSmartCare(t, { clientId: "14838", saved: [...earlierDocuments, laterDraft] });
  const starting = chart.records();
  assert.deepEqual(structuredClone(await chart.read({ allDates: false })), {
    status: "listed", clientId: "14838", documents: [],
  });

  const result = await chart.file();

  assert.equal(result.status, "draft_conflict");
  assert.deepEqual(structuredClone(result.documentIds), ["301"]);
  assert.match(result.reason, /differs from the requested diagnoses/);
  assert.ok(chart.reads.some(read => read.kind === "editor" && read.documentId === "301"));
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

for (const field of ["status", "version"]) {
  test(`B stops when the Documents grid omits a Diagnosis Document's ${field} on a later all-date page`, async t => {
    const chart = simulateSmartCare(t, {
      clientId: "14838",
      saved: [...earlierDocuments, { ...laterDraft, [field]: "" }],
    });
    const starting = chart.records();

    const result = await chart.file();

    assert.equal(result.status, "preflight_failed");
    assert.match(result.reason, /status or version/);
    assert.ok(chart.reads.some(read => read.kind === "all-date list" && read.page === 1));
    assert.deepEqual(chart.writes, []);
    assert.deepEqual(chart.records(), starting);
  });
}

test("B blocks a filing when SmartCare does not identify the requested existing document in the editor", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838", saved: [...earlierDocuments, laterDraft],
    changeResponse: (read, html) => read.kind === "editor" ? hiddenInput("ctl00_Hidden_ClientId", "14838") : html,
  });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "preflight_failed");
  assert.match(result.reason, /did not identify the requested client and document/);
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

test("B preserves the chart when a carried diagnosis lacks a temporary row identifier", async t => {
  const chart = simulateSmartCare(t, { clientId: "14838", chartDiagnoses: [chartDiagnosis], copiedRowId: "2" });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "filing_failed");
  assert.match(result.reason, /could not be identified as a row in the new draft/);
  assert.deepEqual(chart.writes.map(write => write.action), ["new"]);
  assert.deepEqual(chart.records(), starting);
});

test("B blocks a filing when the starting Unsaved Changes list cannot be recognized", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838", pending: [{ html: "<a href='/PendingWork/99'>Clinician pending edit</a>" }],
  });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "preflight_failed");
  assert.match(result.reason, /unrecognized pending/);
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

test("B stops before saving when Unsaved Changes shows an unrecognized item beside the filing's pending item", async t => {
  const unknown = { html: '<a href="#" onclick="OpenOtherPendingWork(99)">Clinician pending edit</a>' };
  const chart = simulateSmartCare(t, {
    clientId: "14838", saved: earlierDocuments, chartDiagnoses: [chartDiagnosis],
    pendingAfterAutosave: [unknown],
  });

  const result = await chart.file();

  assert.deepEqual(chart.writes.filter(write => write.action === "update" || write.action?.startsWith("DeleteUnsaved")), []);
  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /unrecognized pending/);
  assert.deepEqual(chart.records().saved, earlierDocuments);
  assert.deepEqual(chart.records().chartDiagnoses, [chartDiagnosis]);
  assert.deepEqual(chart.records().pending.map(item => item.html ?? item.id), ["223", unknown.html]);
});

const signedDocument = {
  documentId: "611", status: "Signed", version: "1", older: true,
  diagnoses: [{ icd10: "F32.9", type: "Primary", severity: "Low" }],
};

test("C independently verifies a separate unsigned filing after the operator's Flag Alert review", async t => {
  // The training run established the manual review. This chart represents the signed-in tab after that step.
  const chart = simulateSmartCare(t, {
    clientId: "14873", nextDocumentId: "346621", saved: [...earlierDocuments, signedDocument],
  });

  const result = await chart.file();

  assert.deepEqual(structuredClone(result), { status: "filed", clientId: "14873", documentId: "346621" });
  assert.ok(chart.reads.some(read => read.kind === "editor" && read.documentId === "346621"));
  assert.deepEqual(chart.writes.filter(write => write.path === "Documents.aspx"), [
    { path: "Documents.aspx", action: "new" },
    { path: "Documents.aspx", action: "update", documentId: "0", validationRequested: true },
  ]);
  const documents = await chart.read();
  assert.deepEqual(structuredClone(documents), {
    status: "listed", clientId: "14873", documents: [
      { documentId: "346621", status: "In Progress", version: "1" },
      { documentId: "611", status: "Signed", version: "1" },
    ],
  });
  const stored = await chart.read({ documentId: "346621", diagnoses: standardRows });
  assert.equal(stored.status, "verified");
  assert.deepEqual(structuredClone(stored.diagnoses), storedStandardRows);
  assert.deepEqual(chart.records().saved.find(doc => doc.documentId === "611"), signedDocument);
  assert.deepEqual(chart.records().pending, []);
});

test("C reports review when an unsigned validation response is followed by an incomplete editor read", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14873", nextDocumentId: "346621", saved: [signedDocument],
    changeResponse: (read, html) => read.kind === "editor" ? html.replace(/<table>[\s\S]+<\/table>/, "") : html,
  });

  const result = await chart.file();

  assert.equal(result.status, "recovery_required");
  assert.equal(result.documentId, "346621");
  assert.ok(chart.reads.some(read => read.kind === "editor" && read.documentId === "346621"));
  assert.deepEqual(chart.records().saved, [
    { documentId: "346621", status: "In Progress", version: "1", diagnoses: storedStandardRows },
    signedDocument,
  ]);
  assert.deepEqual(chart.records().pending, []);
  assert.ok(chart.writes.every(write => write.action !== "deletedocument"));
});

const scratchClientId = "14815";
const scratchDocumentId = "91007";

test("changed input preserves a verified filing when in-place correction and restoration lack proof", async t => {
  const clientId = scratchClientId;
  const documentId = scratchDocumentId;
  const chart = simulateSmartCare(t, { clientId, nextDocumentId: documentId, saved: [signedDocument] });
  assert.deepEqual(structuredClone(await chart.file()), { status: "filed", clientId, documentId });
  const starting = chart.records();
  const journal = chart.journal();
  assert.equal(journal.length, 1);
  const reads = chart.reads.length;
  const writes = chart.writes.length;

  const result = await chart.file(standardRows.slice(0, 2));

  assert.equal(result.status, "draft_conflict");
  assert.equal(result.clientId, clientId);
  assert.deepEqual(structuredClone(result.documentIds), [documentId]);
  assert.match(result.reason, /direct HTTP proof of a saved in-place correction and restoration/);
  const retryReads = chart.reads.slice(reads);
  assert.ok(retryReads.some(read => read.kind === "editor" && read.documentId === documentId));
  assert.ok(retryReads.some(read => read.kind === "pending list"));
  assert.deepEqual(chart.writes.slice(writes), []);
  assert.deepEqual(chart.records(), starting);
  assert.deepEqual(chart.journal(), journal);
  assert.deepEqual(structuredClone(await chart.file()), { status: "already_filed", clientId, documentId });
});

const changedFilingStates = [
  {
    name: "reordered diagnosis rows",
    change: chart => chart.editSavedDocument(scratchDocumentId, { diagnoses: storedStandardRows.toReversed() }),
    reason: /ordered diagnosis rows differ/,
  },
  {
    name: "a new document version",
    change: chart => chart.editSavedDocument(scratchDocumentId, { version: "2" }),
    reason: /version differs/,
  },
  {
    name: "a signed document",
    change: chart => chart.editSavedDocument(scratchDocumentId, { status: "Signed" }),
    reason: /no longer In Progress/,
  },
  {
    name: "a pending edit",
    change: chart => chart.addPending({ id: "223", clientId: scratchClientId, documentId: scratchDocumentId }),
    reason: /unresolved pending work/,
  },
  {
    name: "unrecognized pending work",
    change: chart => chart.addPending({ html: '<a href="#" onclick="OpenOtherPendingWork(99)">Clinician pending edit</a>' }),
    reason: /unrecognized pending item/,
  },
];

for (const { name, change, reason } of changedFilingStates) {
  test(`changed input reports ${name} as a conflict and preserves the observed state`, async t => {
    const clientId = scratchClientId;
    const documentId = scratchDocumentId;
    const chart = simulateSmartCare(t, { clientId, nextDocumentId: documentId });
    assert.equal((await chart.file()).status, "filed");
    change(chart);
    const starting = chart.records();
    const journal = chart.journal();
    const writes = chart.writes.length;

    const result = await chart.file(standardRows.slice(0, 2));

    assert.equal(result.status, "draft_conflict");
    assert.equal(result.clientId, clientId);
    assert.deepEqual(structuredClone(result.documentIds), [documentId]);
    assert.match(result.reason, reason);
    assert.deepEqual(chart.writes.slice(writes), []);
    assert.deepEqual(chart.records(), starting);
    assert.deepEqual(chart.journal(), journal);
  });
}

const dInput = [...standardRows, { icd10: "F99.99", type: "Additional" }];
const catalogRejections = [
  { name: "reports F99.99 when there is no exact code", status: "catalog_no_match", icd10: "F99.99" },
  {
    name: "rejects a stale previously verified mapping",
    status: "catalog_ambiguous", icd10: "F33.1",
    catalogOverrides: { "F33.1": [mapping("F33.1", 69991, "18818009", 910)] },
  },
  {
    name: "rejects multiple exact matches without a verified selection",
    status: "catalog_ambiguous", icd10: "F99.99",
    catalogOverrides: {
      "F99.99": [mapping("F99.99", 50101, "1001", 101), mapping("F99.99", 50102, "1002", 102)],
    },
  },
];

for (const { name, status, icd10, catalogOverrides } of catalogRejections) {
  test(`D ${name} before changing saved or pending work`, async t => {
    const chart = simulateSmartCare(t, {
      clientId: "14840", saved: [laterDraft], catalogOverrides,
      pending: [{ id: "99", clientId: "14840", documentId: "301", diagnoses: [chartDiagnosis] }],
    });
    const starting = chart.records();
    const storedBefore = await chart.read({ documentId: "301" });

    const result = await chart.file(dInput);

    assert.equal(result.status, status);
    assert.equal(result.clientId, "14840");
    assert.equal(result.icd10, icd10);
    const lookedUp = chart.reads.filter(read => read.kind === "catalog").map(read => read.icd10);
    assert.deepEqual(lookedUp, icd10 === "F99.99" ? ["F33.1", "F41.1", "Z59.00", "F99.99"] : ["F33.1"]);
    assert.deepEqual(chart.writes, []);
    assert.deepEqual(chart.records(), starting);
    assert.equal(storedBefore.status, "read");
    assert.deepEqual(await chart.read({ documentId: "301" }), storedBefore);
  });
}
