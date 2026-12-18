const assert = require("node:assert/strict");
const { test } = require("node:test");
const { redactionDetails } = require("./helpers/smartcare-redaction.cjs");
const { openTab, legacyApproval, hiddenInput, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow,
  receiptIdentity, stageReceipt, draftRevisionXml, pendingEditor } =
  require("./helpers/smartcare-browser.cjs");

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
  const state = structuredClone({ saved, pending, chartDiagnoses });
  const reads = [];
  const writes = [];
  let gridRows = [];
  let pendingToken;
  const filingTokens = new Map();
  const context = openTab(t, {
    ClientID: clientId, CurrentClientName: "Training Client", CurrentHistoryId: 2, globalBannerTabIndex: 0,
    ApplicationLoggedInUserID: 1,
    navigator: { locks: { request: async (name, { ifAvailable }, file) => {
      assert.match(name, /^smartcare-filing:/);
      assert.equal(ifAvailable, true);
      return file({ name });
    } } },
    fetch: async (url, request) => {
      assert.equal(url.origin, context.location.origin);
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
        const result = html instanceof Response ? html : new Response(html);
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
        if (parameters.startsWith("UnsavedChangeId=")) {
          const id = parameters.match(/^UnsavedChangeId=(\d+)\^/)?.[1];
          const item = state.pending.find(row => row.id === id && row.clientId === clientId && row.documentId === "0");
          assert.ok(item);
          return reply("pending editor", pendingEditor(id, item.diagnoses, legacyApproval, clientId));
        }
        const documentId = parameters.match(/^DocumentId=(\d+)\^MoreDetail=N\^/)?.[1];
        assert.match(parameters, new RegExp(`\\^clientId=${clientId}\\^`));
        const stored = state.saved.find(doc => doc.documentId === documentId);
        assert.ok(stored);
        return reply("editor", editor(stored, clientId, {
          FilingAttempt: filingTokens.get(documentId), FilingOperatorId: "1", PageDataSetXml: draftRevisionXml(stored),
        }), { documentId });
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
          return response(changeResponse({ kind: "new draft" }, stageReceipt(legacyApproval, clientId, "1", "2", action, {
            ObjectDocumentInformation: { DocumentId: 0, Author: "Training User" },
            PageDataSetXml: `<DataSetDocumentMaster><Documents><AuthorId>1</AuthorId></Documents>
              ${copied}</DataSetDocumentMaster>`,
          })));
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
          filingTokens.set(document.documentId, pendingToken);
          state.pending.splice(pendingIndex, 1);
          return response(metadata({
            ...receiptIdentity(legacyApproval, clientId, "1", "2", "update"), UnsavedChangeId: target.UnsavedChangeId,
            FilingAttempt: pendingToken, DocumentId: document.documentId, DocumentVersion: document.version,
            RequestProcessed: true, PageDataSetXml: draftRevisionXml(document),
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
        return response(changeResponse({ kind: "grid delete" }, stageReceipt(legacyApproval, clientId, "1", "2", action, {
          PrimaryKeyValue: write.rowId, DocumentVersionId: "-1",
        })));
      }

      if (path === "Detail.aspx" && action === "InsertCustomGrid") {
        const { icd10, icd10Id, snomedCode, type, severity, order } = parseDiagnosisRow(context, request.body);
        if (icd10 === "F33.1") {
          assert.equal(icd10Id, "69991");
          assert.equal(snomedCode, "16264901000119109");
        }
        const row = { icd10, type, severity, order };
        gridRows.push(row);
        return response(changeResponse({ kind: "grid insert" }, stageReceipt(legacyApproval, clientId, "1", "2", action, {
          DocumentVersionId: "-1", ICD10Code: icd10, DiagnosisOrder: order, DiagnosisTypeText: type, SeverityText: severity,
        })));
      }

      if (path === "AjaxUnSavedChanges.aspx" && fn === "Autosave") {
        assert.equal(url.searchParams.get("KeyFieldValue"), "0");
        assert.equal(request.body.get("UnsavedChangeId"), "0");
        const id = "223";
        pendingToken = request.body.get("CustomScreenFilters").split("=")[1];
        state.pending.push({ id, clientId, documentId: "0", diagnoses: structuredClone(gridRows) },
          ...structuredClone(pendingAfterAutosave));
        return response(JSON.stringify({ ...receiptIdentity(legacyApproval, clientId, "1", "2", "Autosave"),
          UnsavedChangeId: Number(id), DocumentId: 0, FilingAttempt: pendingToken, Error: "", DSXmlMergeError: "" }));
      }

      assert.fail(`Unexpected write to ${path} (${action ?? fn})`);
    },
  }, { approval: legacyApproval });
  return {
    file(diagnoses = standardRows, options) {
      return context.smartCareFile(new Blob([JSON.stringify({ clientId, diagnoses })]), options);
    },
    read: (input = {}) => context.smartCareReadback({ clientId, allDates: true, ...input }),
    reads,
    writes,
    records: () => structuredClone(state),
    journal: () => Object.entries(context.localStorage),
    addSavedDocument(document) {
      state.saved.push(structuredClone(document));
    },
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
    documents: [{ documentId: "346620", status: "In Progress", version: "1" }],
    diagnoses: storedStandardRows,
    revision: '["346620","1","2026-04-01T18:15:00","2026-04-01T18:15:00"]',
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

test("B preserves a later-page draft identified by its screen 978 handler when the title is missing", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838", saved: [...earlierDocuments, laterDraft],
    changeResponse: (read, html) => read.kind === "all-date list" && read.page === 1
      ? html.replace(' title="Diagnosis Document"', "").replace(">Diagnosis Document</span>", "></span>") : html,
  });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "draft_conflict");
  assert.deepEqual(structuredClone(result.documentIds), ["301"]);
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

const signedDiagnosis = { ...laterDraft, documentId: "304", status: "Signed" };
const paginatedChart = [signedDiagnosis, earlierDocuments[0], laterDraft];
for (const kind of ["all-date list", "editor"]) {
  test(`filing stops on a foreign clinic's ${kind} without copying response data into diagnostics or checkpoints`, async t => {
    const chart = simulateSmartCare(t, {
      clientId: "14838",
      saved: paginatedChart,
      changeResponse: (read, html) => {
        if (read.kind !== kind || (kind === "all-date list" && read.page !== 1)) return html;
        const foreignScope = { ClientId: "14838", ClinicId: "Other synthetic clinic" };
        if (kind === "all-date list") return html.replace(metadata({ ClientId: "14838" }), metadata(foreignScope));
        return editor({ ...laterDraft, diagnoses: [{ icd10: "Z99.8", type: "Additional", severity: "High" }] }, "14838", foreignScope);
      },
    });
    const starting = chart.records();
    let timing;
    const result = await chart.file(standardRows, { onTiming: value => { timing = value; } });

    assert.equal(result.status, "scope_denied");
    assert.equal(result.operation, kind === "all-date list" ? "documents_page" : "document_editor");
    assert.deepEqual(Object.keys(result).sort(), ["operation", "phase", "reason", "runRef", "status"]);
    assert.equal(result.reason, "SmartCare did not confirm the authorized response scope.");
    assert.equal(timing.finished, true);
    assert.doesNotMatch(redactionDetails(timing), /14838|Z99\.8|Other synthetic clinic/);
    assert.equal(chart.reads.at(-1).kind, kind);
    assert.ok(!chart.reads.some(read => read.kind === "pending list"));
    assert.deepEqual(chart.writes, []);
    assert.deepEqual(chart.journal(), []);
    assert.deepEqual(chart.records(), starting);
  });
}

const paginationFaults = [
  {
    name: "a Diagnosis Document repeated across pages",
    page: 1,
    change: html => html.replace("978, 301, 0", "978, 304, 0"),
    reason: /Documents list changed during pagination/,
  },
  {
    name: "an incorrect page index",
    page: 1,
    change: html => html.replace("dxo.pageIndex=1;", "dxo.pageIndex=0;"),
    reason: /Documents pagination/,
  },
  {
    name: "a page count that changes during the read",
    page: 1,
    change: html => html.replace("dxo.pageCount=2;", "dxo.pageCount=1;"),
    reason: /Documents pagination/,
  },
  {
    name: "a zero-page report that still lists a Diagnosis Document",
    page: 0,
    change: html => html.replace("dxo.pageCount=2;", "dxo.pageCount=0;"),
    reason: /Documents pagination/,
  },
  {
    name: "a zero-page report that lists only Progress Notes on the first page",
    page: 0,
    saved: [...earlierDocuments, laterDraft],
    change: html => html.replace("dxo.pageCount=2;", "dxo.pageCount=0;"),
    reason: /Documents pagination/,
  },
];

for (const { name, page, saved = paginatedChart, change, reason } of paginationFaults) {
  test(`filing preserves the chart when Documents returns ${name}`, async t => {
    const chart = simulateSmartCare(t, {
      clientId: "14838",
      saved,
      changeResponse: (read, html) => read.kind === "all-date list" && read.page === page ? change(html) : html,
    });
    const starting = chart.records();

    const result = await chart.file();

    assert.deepEqual(chart.writes, []);
    assert.equal(result.status, "preflight_failed");
    assert.match(result.reason, reason);
    assert.ok(chart.reads.some(read => read.kind === "all-date list" && read.page === page));
    assert.deepEqual(chart.records(), starting);
  });
}

test("readback accepts a zero-page report when the Documents grid has controls and no records", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838",
    changeResponse: (read, html) => read.kind === "all-date list"
      ? html.replace("dxo.pageCount=1;", "dxo.pageCount=0;").replace(
        "</table>",
        '<tr><td><button onclick="OpenDocument(0, 100, 0, 0)">New</button></td></tr></table>',
      ) : html,
  });

  const result = await chart.read();

  assert.deepEqual(structuredClone(result), { status: "listed", clientId: "14838", documents: [] });
});

for (const status of [401, 403]) {
  test(`filing reports a session failure when HTTP ${status} has an unreadable body`, async t => {
    const chart = simulateSmartCare(t, {
      clientId: "14838",
      saved: paginatedChart,
      changeResponse: (read, html) => read.kind === "all-date list" && read.page === 1
        ? new Response(new ReadableStream({
          start(controller) {
            controller.error(new TypeError("Simulated response stream failure"));
          },
        }), { status }) : html,
    });
    const starting = chart.records();

    const result = await chart.file();

    assert.equal(result.status, "session_unavailable");
    assert.equal(result.clientId, undefined);
    assert.equal(result.operation, "documents_page");
    assert.deepEqual(chart.writes, []);
    assert.deepEqual(chart.records(), starting);
  });
}

test("filing recognizes SmartCare's HTTP 200 session expiry metadata before writing", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838",
    saved: paginatedChart,
    changeResponse: (read, html) => read.kind === "all-date list" && read.page === 1
      ? metadata({
        ErrorInfo: "SessionExpired",
        LoggedInUserId: 0,
        RedirectURL: "/AppleseedSmartcareTrain/Login.aspx?Status=Logout&SessionExpire=Y",
      }) : html,
  });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "session_unavailable");
  assert.equal(result.clientId, undefined);
  assert.equal(result.operation, "documents_page");
  assert.match(result.reason, /session expired/i);
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

test("a transport failure on a later Documents page stops filing", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838",
    saved: paginatedChart,
    changeResponse: (read, html) => {
      if (read.kind === "all-date list" && read.page === 1) throw new TypeError("Simulated Documents transport failure");
      return html;
    },
  });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "preflight_failed");
  assert.equal(result.reason, "The SmartCare response could not be read.");
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

test("filing identifies an invalid severity before reading the chart", async t => {
  const chart = simulateSmartCare(t, { clientId: "14838", saved: paginatedChart });
  const starting = chart.records();

  const result = await chart.file([standardRows[0], { ...standardRows[1], severity: 2 }]);

  assert.equal(result.status, "invalid_input");
  assert.match(result.reason, /Diagnosis 2.*severity/);
  assert.deepEqual(chart.reads, []);
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

test("filing identifies the affected code when a later catalog response is truncated", async t => {
  const chart = simulateSmartCare(t, {
    clientId: "14838",
    saved: paginatedChart,
    changeResponse: (read, html) => read.kind === "catalog" && read.icd10 === "F41.1" ? html.slice(0, -1) : html,
  });
  const starting = chart.records();

  const result = await chart.file();

  assert.equal(result.status, "preflight_failed");
  assert.equal(result.clientId, "14838");
  assert.equal(result.icd10, "F41.1");
  assert.match(result.reason, /catalog lookup could not be read/);
  assert.deepEqual(chart.writes, []);
  assert.deepEqual(chart.records(), starting);
});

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

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /could not be identified as a row in the new draft/);
  assert.deepEqual(chart.writes.map(write => write.action), ["new"]);
  assert.deepEqual(chart.records(), starting);
});

test("a new-draft acknowledgement for another clinic stops before staging or cleanup", async t => {
  const chart = simulateSmartCare(t, { clientId: "14838", chartDiagnoses: [chartDiagnosis],
    changeResponse: (read, html) => read.kind === "new draft"
      ? html.replace(legacyApproval.clinic, "Other synthetic clinic")
      : html,
  });
  const result = await chart.file();

  assert.equal(result.status, "recovery_required");
  assert.equal(result.operation, "draft_new");
  assert.deepEqual(chart.writes.map(write => write.action), ["new"]);
  assert.deepEqual(chart.records().chartDiagnoses, [chartDiagnosis]);
  assert.doesNotMatch(redactionDetails([result, chart.journal()]), /Other synthetic clinic/);
});

for (const [kind, expectedOperation, mutate, actions] of [
  ["new draft", "draft_new", html => html.replace("Training User", "Training User^newAuhorId=777"), ["new"]],
  ["grid delete", "grid_delete", html => html.replace('Value&quot;:&quot;-2', 'Value&quot;:&quot;-88'), ["new", "DeleteCustomGrid"]],
  ["grid insert", "grid_insert", html => html.replace('DiagnosisOrder&quot;:1', 'DiagnosisOrder&quot;:9'),
    ["new", "DeleteCustomGrid", "InsertCustomGrid"]],
]) {
  test(`filing stops at a ${kind} response with an unexpected write target or argument`, async t => {
    const chart = simulateSmartCare(t, { clientId: "14838", chartDiagnoses: [chartDiagnosis],
      changeResponse: (request, html) => request.kind === kind ? mutate(html) : html,
    });

    const result = await chart.file();

    assert.equal(result.status, "recovery_required");
    if (kind !== "new draft") assert.equal(result.operation, expectedOperation);
    assert.deepEqual(chart.writes.map(write => write.action), actions);
    assert.deepEqual(chart.records().chartDiagnoses, [chartDiagnosis]);
    assert.deepEqual(chart.records().pending, []);
    assert.doesNotMatch(redactionDetails([result, chart.journal()]), /Training User|newAuhorId|"-88"/);
  });
}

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

test("a mixed-chart pending response after autosave stops before save or restoration and preserves the last receipt", async t => {
  const foreign = { id: "783174", clientId: "783175", documentId: "783176" };
  const chart = simulateSmartCare(t, { clientId: "14838", pendingAfterAutosave: [foreign] });
  const timing = [];

  const result = await chart.file(standardRows, { onTiming: event => timing.push(event) });

  assert.equal(result.status, "recovery_required");
  assert.equal(result.operation, "pending_list");
  assert.deepEqual(chart.writes.map(write => write.action), ["new", "InsertCustomGrid", "InsertCustomGrid",
    "InsertCustomGrid", "Autosave"]);
  assert.equal(chart.reads.filter(read => read.kind === "pending list").length, 2);
  assert.equal(chart.reads.at(-1).kind, "pending list");
  assert.deepEqual(chart.records().pending.map(item => item.id), ["223", foreign.id]);
  const journal = chart.journal();
  assert.equal(journal.length, 1);
  assert.equal(JSON.parse(journal[0][1]).pendingId, "223");
  assert.doesNotMatch(redactionDetails({ result, timing, journal }), /783174|783175|783176/);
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
    changeResponse: (read, html) => read.kind === "editor" ? html.replace(/<table\b[\s\S]*<\/table>/, "") : html,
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

test("an identical rerun preserves both drafts when another Diagnosis Document is In Progress", async t => {
  const chart = simulateSmartCare(t, { clientId: "14824" });
  const filed = await chart.file();
  assert.equal(filed.status, "filed");

  chart.addSavedDocument(laterDraft);
  const records = chart.records();
  const journal = chart.journal();
  const writes = chart.writes.length;

  const repeated = await chart.file();

  assert.equal(repeated.status, "recovery_required");
  assert.match(repeated.reason, /In Progress.*346620.*301/);
  assert.deepEqual(chart.records(), records);
  assert.deepEqual(chart.journal(), journal);
  assert.equal(chart.writes.length, writes);
});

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
  {
    name: "identifies the client and code for an incomplete verified catalog mapping",
    status: "preflight_failed", icd10: "F33.1",
    catalogOverrides: { "F33.1": [{ ...catalog["F33.1"][1], Billable: undefined }] },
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
