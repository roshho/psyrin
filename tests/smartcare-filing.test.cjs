const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openTab, loadModule, legacyApproval, loadPanel, metadata, documentGrid, editor, parseDiagnosisRow,
  receiptIdentity, stageReceipt, draftRevisionXml, pendingEditor, simulatedStorage } = require("./helpers/smartcare-browser.cjs");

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

function simulateSmartCare(t, { documents = [], pendingDraftId, beforeRequest = () => {}, afterRequest = () => {} } = {}) {
  const timeline = [];
  const saved = structuredClone(documents);
  const storage = new Map();
  const heldLocks = new Set();
  const filingTokens = new Map();
  const browser = openTab(t, {
    ClientID: Number(clientId), CurrentClientName: "Training Client A",
    CurrentHistoryId: 7, globalBannerTabIndex: 2, ApplicationLoggedInUserID: 51,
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

test("client A gets one validated unsigned Diagnosis Document and an identical rerun keeps it", async t => {
  const smartCare = simulateSmartCare(t);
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

test("the browser module files diagnosis objects and returns results without opening filing UI", async t => {
  const smartCare = simulateSmartCare(t);
  const tab = smartCare.browser;
  const browserGlobals = [
    "location", "document", "DOMParser", "XMLSerializer", "navigator", "localStorage", "fetch",
    "ClientID", "CurrentClientName", "CurrentHistoryId", "globalBannerTabIndex", "ApplicationLoggedInUserID",
  ];
  const runtimeGlobals = [
    "smartCareReadback", "smartCarePrepare", "smartCarePreflight", "smartCareInspectDrafts", "smartCareFile",
    "smartCareFileDiagnosisDraft",
  ];
  for (const key of [...browserGlobals, ...runtimeGlobals]) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else delete globalThis[key];
    });
  }

  const { fileDiagnosisDraft } = await loadModule(t, legacyApproval);
  assert.equal((await fileDiagnosisDraft({ clientId, diagnoses })).status, "preflight_failed");
  for (const key of browserGlobals) {
    Object.defineProperty(globalThis, key, { configurable: true, get: () => tab[key] });
  }

  assert.equal((await fileDiagnosisDraft(undefined)).status, "invalid_input");
  assert.equal((await fileDiagnosisDraft({ clientId, diagnoses: Array(1) })).status, "invalid_input");
  assert.equal((await fileDiagnosisDraft({ clientId: "14825", diagnoses })).status, "wrong_client");
  assert.deepEqual(smartCare.timeline, []);

  const first = await fileDiagnosisDraft({ clientId, diagnoses });
  assert.deepEqual(first, { status: "filed", clientId, documentId });
  assert.deepEqual((await smartCare.read()).diagnoses, expectedRows);
  const repeatStart = smartCare.timeline.length;
  assert.deepEqual(await fileDiagnosisDraft({ clientId, diagnoses }), { status: "already_filed", clientId, documentId });
  const changed = await fileDiagnosisDraft({ clientId, diagnoses: diagnoses.slice(0, 2) });
  assert.equal(changed.status, "draft_conflict");
  assert.deepEqual(changed.documentIds, [documentId]);
  assert.match(changed.checkpointChanges[0], /Removed Z59\.00/);
  assert.ok(smartCare.timeline.slice(repeatStart).every(event => !event.write));
  assert.equal(tab.document.querySelector("#psyrin-smartcare-panel, #psyrin-checkpoint-warning"), null);
});

test("filing and a zero-write rerun report their own request counts and elapsed times", async t => {
  const smartCare = simulateSmartCare(t);
  for (const expectedStatus of ["filed", "already_filed"]) {
    const phases = [];
    const before = smartCare.timeline.length;
    let timing;
    const result = await smartCare.browser.smartCareFile(diagnosisFile, {
      onTiming(snapshot) {
        phases.push(snapshot.phase);
        timing = snapshot;
      },
    });

    assert.equal(result.status, expectedStatus);
    assert.equal(timing.finished, true);
    assert.ok(timing.elapsedMs > 0);
    const requests = smartCare.timeline.slice(before);
    assert.equal(timing.requests.reduce((sum, request) => sum + request.count, 0), requests.length);
    assert.equal(requests.length, expectedStatus === "filed" ? 27 : 11);
    assert.ok(timing.requests.every(request => request.elapsedMs >= 0));
    assert.ok(phases.includes("verify"));
    assert.ok(timing.phases.some(phase => phase.phase === "verify" && phase.elapsedMs > 0));
    assert.equal(phases.includes("save"), expectedStatus === "filed");
    assert.equal(timing.requests.some(request => request.operation === "Documents.aspx · update"), expectedStatus === "filed");
  }
});

test("the bundled panel keeps the filing modal open until the verified result and timing are ready", { timeout: 5000 }, async t => {
  const smartCare = simulateSmartCare(t);
  const panel = loadPanel(smartCare.browser);
  smartCare.browser.smartCareOpenPanel();

  const hosts = smartCare.browser.document.querySelectorAll("#psyrin-smartcare-panel");
  assert.equal(hosts.length, 1);
  const file = panel.querySelector('input[type="file"]');
  const approval = panel.querySelector("#chart-reviewed");
  const button = panel.querySelector('button[type="submit"]');
  const window = file.ownerDocument.defaultView;

  Object.defineProperty(file, "files", { value: [diagnosisFile] });
  file.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(button.disabled, true);
  approval.checked = true;
  approval.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(button.disabled, false);
  assert.equal(smartCare.timeline.length, 0);

  smartCare.browser.globalBannerTabIndex = 3;
  button.form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.equal(approval.checked, false);
  assert.equal(smartCare.timeline.length, 0);
  approval.checked = true;
  approval.dispatchEvent(new window.Event("change", { bubbles: true }));

  const status = panel.querySelector("#run-status");
  const progress = panel.querySelector("dialog");
  const finished = new Promise(resolve => {
    const observer = new window.MutationObserver(() => {
      if (status.hidden) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(status, { childList: true, subtree: true });
  });
  assert.equal(progress.open, false);
  button.form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.equal(progress.open, true);
  assert.match(progress.textContent, /Check input and catalog/);
  assert.equal(button.disabled, true);
  assert.equal(progress.dispatchEvent(new window.Event("cancel", { cancelable: true })), false);
  await finished;
  assert.equal(progress.open, false);
  assert.equal(panel.activeElement, status);
  assert.match(status.textContent, /Filed.*91001/);
  assert.match(panel.textContent, /27 HTTP requests/);
  assert.match(panel.textContent, /Verify saved draft/);
  assert.equal((await smartCare.read()).status, "verified");
});

test("the panel requires renewed chart and Flag Alert confirmation if the authorized context changes at launch", { timeout: 5000 }, async t => {
  const smartCare = simulateSmartCare(t);
  const panel = loadPanel(smartCare.browser);
  const file = panel.querySelector('input[type="file"]');
  const reviewed = panel.querySelector("#chart-reviewed");
  const status = panel.querySelector("#run-status");
  const dialog = panel.querySelector("dialog");
  const window = file.ownerDocument.defaultView;
  Object.defineProperty(file, "files", { value: [diagnosisFile] });
  reviewed.checked = true;
  dialog.showModal = () => {
    dialog.open = true;
    smartCare.browser.CurrentHistoryId = 8;
  };
  const settled = new Promise(resolve => {
    const observer = new window.MutationObserver(() => {
      if (status.hidden || dialog.open) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(status, { attributes: true });
  });

  file.form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settled;

  assert.match(status.textContent, /Flag Alert confirmation must be renewed/);
  assert.equal(reviewed.checked, false);
  assert.equal(panel.querySelector('button[type="submit"]').disabled, true);
  assert.deepEqual(smartCare.timeline, []);
});

for (const leavePanel of ["focus SmartCare", "interact with SmartCare", "leave the browser window"]) {
  test(`the panel requires a fresh Flag Alert confirmation after the operator can ${leavePanel}`, t => {
    const smartCare = simulateSmartCare(t);
    const { browser, timeline } = smartCare;
    const panel = loadPanel(browser);
    const file = panel.querySelector('input[type="file"]');
    const reviewed = panel.querySelector("#chart-reviewed");
    const submit = panel.querySelector('button[type="submit"]');
    const window = file.ownerDocument.defaultView;
    const smartCareControl = browser.document.createElement("button");
    browser.document.body.append(smartCareControl);

    Object.defineProperty(file, "files", { value: [diagnosisFile] });
    reviewed.focus();
    reviewed.click();
    assert.equal(submit.disabled, false);
    file.focus();
    assert.equal(reviewed.checked, true);

    if (leavePanel === "focus SmartCare") smartCareControl.focus();
    if (leavePanel === "interact with SmartCare") {
      smartCareControl.dispatchEvent(new window.Event("pointerdown", { bubbles: true, composed: true }));
    }
    if (leavePanel === "leave the browser window") window.dispatchEvent(new window.Event("blur"));
    const original = browser.ClientID;
    browser.ClientID = "14838";
    browser.ClientID = original;
    reviewed.focus();

    assert.equal(reviewed.checked, false);
    assert.equal(submit.disabled, true);
    submit.form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    assert.deepEqual(timeline, []);
    reviewed.click();
    assert.equal(submit.disabled, false);
  });
}

test("an existing exact draft without attributable validation blocks filing and stays intact", async t => {
  const smartCare = simulateSmartCare(t, { documents: [{ ...storedDocument, rows: expectedRows }] });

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

test("filing reports and preserves pending work on an existing exact draft", async t => {
  const smartCare = simulateSmartCare(t, {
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

test("an existing draft with the requested rows in a different order conflicts and stays intact", async t => {
  const differentRows = [expectedRows[0], expectedRows[2], expectedRows[1]];
  const smartCare = simulateSmartCare(t, { documents: [{ ...storedDocument, rows: differentRows }] });

  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "draft_conflict");
  assert.equal(result.clientId, clientId);
  assert.deepEqual(structuredClone(result.documentIds), [documentId]);
  assert.deepEqual((await smartCare.list()).documents, [storedDocument]);
  assert.deepEqual((await smartCare.read()).diagnoses, differentRows);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
  assert.deepEqual(smartCare.writes(), []);
});

test("multiple In Progress drafts conflict even when one matches and both stay intact", async t => {
  const otherDraft = { ...storedDocument, documentId: "91002" };
  const otherRows = [expectedRows[0]];
  const smartCare = simulateSmartCare(t, { documents: [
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

test("malformed JSON and an empty diagnosis list are rejected without a SmartCare request", async t => {
  const { browser, timeline } = simulateSmartCare(t);
  const malformed = await browser.smartCareFile(new Blob(["{"]));
  const empty = await browser.smartCareFile(new Blob([JSON.stringify({ clientId, diagnoses: [] })]));
  assert.equal(malformed.status, "invalid_input");
  assert.match(malformed.reason, /readable JSON/);
  assert.equal(empty.status, "invalid_input");
  assert.match(empty.reason, /at least one diagnosis/);
  assert.deepEqual(timeline, []);
});

test("cancelling the file picker returns input_cancelled without a SmartCare request", async t => {
  const { browser, timeline } = simulateSmartCare(t);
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

test("filing on a different open chart stops before requesting SmartCare", async t => {
  const { browser, timeline } = simulateSmartCare(t);
  browser.ClientID = 14815;
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "wrong_client");
  assert.equal(result.clientId, undefined);
  assert.deepEqual(timeline, []);
});

test("an open chart that becomes stale during the Documents read stops the filing", async t => {
  const { browser, writes } = simulateSmartCare(t, {
    afterRequest(event, context) {
      if (event.path === "List.aspx") context.CurrentHistoryId += 1;
    },
  });
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "wrong_client");
  assert.equal(result.operation, "documents_list");
  assert.deepEqual(writes(), []);
});

test("filing without a signed-in browser context stops before requesting SmartCare", async t => {
  const { browser, timeline } = simulateSmartCare(t);
  browser.document.querySelector = () => null;
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "session_unavailable");
  assert.deepEqual(timeline, []);
});

test("SmartCare's active-session warning stops the filing without a write", async t => {
  const { browser, writes } = simulateSmartCare(t, {
    beforeRequest: () => "<p>There may be another session that is active.</p>",
  });
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "session_unavailable");
  assert.match(result.reason, /active-session warning/);
  assert.deepEqual(writes(), []);
});

test("an operator change during catalog lookup stops before any SmartCare write", async t => {
  const { browser, writes } = simulateSmartCare(t, {
    afterRequest(event, context) {
      if (event.path === "ICDTenDiagnosisDocumentHandler.ashx") context.ApplicationLoggedInUserID = 52;
    },
  });
  const result = await browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "session_unavailable");
  assert.equal(result.clientId, undefined);
  assert.equal(result.operation, "catalog_lookup");
  assert.deepEqual(writes(), []);
});

test("preflight stops when the banner tab changes during catalog lookup", async t => {
  const { browser, writes } = simulateSmartCare(t, {
    afterRequest(event, context) {
      if (event.path === "ICDTenDiagnosisDocumentHandler.ashx") context.globalBannerTabIndex = 3;
    },
  });
  const result = await browser.smartCarePreflight(diagnosisFile);
  assert.equal(result.status, "wrong_client");
  assert.equal(result.operation, "catalog_lookup");
  assert.deepEqual(writes(), []);
});

test("an overlapping run on the same chart cannot start another draft", { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const continueFiling = Promise.withResolvers();
  const smartCare = simulateSmartCare(t, {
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

test("switching charts after a grid write stops further writes and requires recovery", async t => {
  const smartCare = simulateSmartCare(t, {
    afterRequest(event, context) {
      if (event.action === "InsertCustomGrid") context.ClientID = 14815;
    },
  });
  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "recovery_required");
  assert.equal(result.clientId, undefined);
  assert.equal(result.operation, "grid_insert");
  assert.deepEqual(smartCare.writes(), ["new", "InsertCustomGrid"]);
  assert.deepEqual(await smartCare.pending(), { UnsavedChangeId: 0, UnsavedChangeHTML: "" });
});

test("losing the session after SmartCare retains an autosave stops the save and requires recovery", async t => {
  const smartCare = simulateSmartCare(t, {
    afterRequest(event, context) {
      if (event.action === "Autosave") context.document.querySelector = () => null;
    },
  });
  const result = await smartCare.browser.smartCareFile(diagnosisFile);
  assert.equal(result.status, "recovery_required");
  assert.equal(result.clientId, undefined);
  assert.equal(result.operation, "autosave");
  assert.deepEqual(smartCare.writes(), ["new", "InsertCustomGrid", "InsertCustomGrid", "InsertCustomGrid", "Autosave"]);
  const pending = await smartCare.pending();
  assert.equal(pending.UnsavedChangeId, Number(pendingId));
  assert.match(pending.UnsavedChangeHTML, /OpenUnsavedChangesDocument/);
});
