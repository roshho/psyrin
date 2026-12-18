const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openTab, legacyApproval, loadPanel, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow } =
  require("./helpers/smartcare-browser.cjs");

const clientId = "14815";
const diagnoses = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional" },
  { icd10: "Z59.00", type: "Provisional" },
];
const corrected = [diagnoses[0], diagnoses[2]];
const signed = { documentId: "600", status: "Signed", version: "1" };
const checkpointKey = `psyrin:filing:v1:1:${clientId}`;
const writeOperations = new Set([
  "new", "InsertCustomGrid", "DeleteCustomGrid", "Autosave", "update", "deletedocument", "DeleteUnsavedChangesById",
]);
const catalog = [
  ["F33.1", 69991, "16264901000119109"],
  ["F41.1", 70013, "191708009"],
  ["Z59.00", 74477, "105526001"],
].map(([ICD10Code, ICD10CodeId, SNOMEDCTCode]) => ({
  ICD10Code, ICD10CodeId, SNOMEDCTCode, SNOMEDCTCodeId: 123,
  SNOMEDCTDescription: "Test SNOMED description", DSMDescription: "Test catalog description", Billable: "Y",
}));

function diagnosisFile(rows) {
  return new Blob([JSON.stringify({ clientId, diagnoses: rows })]);
}

function trainingFixture(t, { pendingEvidence = false, savedEvidence = false } = {}) {
  const documents = new Map([[signed.documentId, { ...signed }]]);
  const pending = new Map();
  const storage = new Map();
  const events = [];
  let grid = [];
  let editableDocument;
  let gridIds = [];
  let modification = 0;
  let nextDocument = 701;
  let nextPending = 201;
  let timestamp = "tab-1";
  let activeTab;
  const fixture = { documents, pending, storage, events };

  function editorMetadata(record, pendingId = "0") {
    const documentId = record.documentId;
    const versionId = documentId === "0" ? "-1" : "501";
    const modified = record.modified ?? "2026-12-17T00:00:00.000-05:00";
    const rows = record.rows.map((_, index) => `<DocumentDiagnosisCodes><DocumentDiagnosisCodeId>${index + 101}</DocumentDiagnosisCodeId>
      <DocumentVersionId>${versionId}</DocumentVersionId></DocumentDiagnosisCodes>`);
    return {
      ClientId: clientId, UnsavedChangeId: pendingId, ScreenWithUnsavedChanges: pendingId === "0" ? null : "Y",
      UnsavedConcurrency: "False",
      ObjectDocumentInformation: {
        DocumentId: documentId, DocumentVersionId: versionId, CurrentVersionStatusName: record.status, Author: "Operator",
      },
      PageDataSetXml: `<DataSetDocumentMaster><Documents><DocumentId>${documentId}</DocumentId>
        <AuthorId>1</AuthorId><ModifiedDate>${modified}</ModifiedDate></Documents>
        <DocumentVersions><DocumentId>${documentId}</DocumentId><DocumentVersionId>${versionId}</DocumentVersionId>
        <RevisionNumber>1</RevisionNumber><ModifiedDate>${modified}</ModifiedDate></DocumentVersions>
        ${rows.join("")}</DataSetDocumentMaster>`,
    };
  }

  function tab() {
    const browser = openTab(t, {
      ClientID: clientId,
      CurrentClientName: "Scratch Client",
      CurrentHistoryId: "2",
      globalBannerTabIndex: "0",
      ApplicationLoggedInUserID: "1",
      navigator: { locks: { request: async (_name, _options, callback) => callback({}) } },
      localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem(key, value) {
          const attempt = JSON.parse(value);
          fixture.beforeRecord?.(attempt);
          storage.set(key, value);
          fixture.afterRecord?.(attempt);
        },
        removeItem: key => storage.delete(key),
      },
      async fetch(url, { body }) {
        const action = body.get("action");
        const parameters = new URLSearchParams((body.get("requestParametersValues") ?? "").replaceAll("^", "&"));
        const documentId = parameters.get("DocumentId");
        const endpoint = url.pathname.split("/").at(-1);
        const operation = url.searchParams.get("FunctionName") ?? (documentId ? "editor" : action || endpoint);
        events.push(operation);
        const override = fixture.beforeResponse?.(operation, browser);
        if (override) return { url: url.href, ok: false, status: override, text: async () => "" };

        let data;
        switch (operation) {
          case "ICDTenDiagnosisDocumentHandler.ashx":
            data = JSON.stringify(catalog.filter(row => row.ICD10Code === parameters.get("SearchKeyWord")));
            break;
          case "List.aspx":
          case "FilterListPageData":
            data = documentGrid([...documents.values()].filter(row => row.documentId !== fixture.omittedDocumentId)) +
              metadata({ ClientId: clientId }) + (fixture.incompleteList ? "" : "<script>dxo.pageCount=1; dxo.pageIndex=0;</script>");
            break;
          case "editor": {
            const pendingId = parameters.get("UnsavedChangeId");
            const edit = pendingId && pendingEvidence ? pending.get(pendingId) : undefined;
            if (edit) {
              const draft = documents.get(documentId);
              const record = { ...draft, documentId, rows: edit.rows };
              data = editor({ ...record, diagnoses: record.rows, metadata: editorMetadata(record, pendingId) }, clientId);
            } else {
              const draft = documents.get(documentId);
              if (savedEvidence) {
                editableDocument = documentId;
                grid = structuredClone(draft.rows);
                gridIds = grid.map((_, index) => String(index + 101));
              }
              data = editor({ ...draft, diagnoses: draft.rows, metadata: savedEvidence ? editorMetadata(draft) : undefined }, clientId);
            }
            break;
          }
          case "validatedocument":
            assert.ok(savedEvidence);
            assert.ok(documents.has(parameters.get("documentId")));
            data = metadata({ Action: "validatedocument", RequestProcessed: true, ClientId: clientId, ScreenId: 978, HistoryId: "2",
              UnsavedChangeId: 0, ValidationInfoHTML: fixture.readOnlyValidationError ?? "", ErrorInfo: "", ErrorHTML: "", WarningInfoHTML: null });
            break;
          case "GetUnsavedChangesList": {
            const listed = [...pending.values()].filter(item => item.id !== fixture.omittedPendingId);
            data = JSON.stringify({ UnsavedChangeId: 0, UnsavedChangeHTML: listed.map(item =>
              pendingEntry({ ...item, clientId: item.client })).join("") });
            break;
          }
          case "new":
            grid = [];
            gridIds = [];
            editableDocument = undefined;
            data = metadata({ ClientId: clientId, ObjectDocumentInformation: { DocumentId: 0, Author: "Operator" },
              PageDataSetXml: "<DataSetDocumentMaster><Documents><AuthorId>1</AuthorId></Documents></DataSetDocumentMaster>" });
            break;
          case "InsertCustomGrid": {
            const { icd10, type, severity, order } = parseDiagnosisRow(browser, body, editableDocument ? "501" : "-1");
            assert.equal(order, grid.length + 1);
            grid.push({ icd10, type, severity });
            gridIds.push("");
            data = metadata({ ErrorInfo: "" }) + `<div>${icd10}</div>`;
            break;
          }
          case "DeleteCustomGrid": {
            const index = gridIds.indexOf(body.get("PrimaryKeyValue"));
            assert.ok(editableDocument && index >= 0);
            grid.splice(index, 1);
            gridIds.splice(index, 1);
            data = metadata({ ErrorInfo: "" });
            break;
          }
          case "Autosave": {
            const id = String(nextPending++);
            const token = pendingEvidence ? body.get("CustomScreenFilters").split("=")[1] : undefined;
            const record = { id, client: clientId, screen: "978", documentId: editableDocument ?? "0", rows: [...grid] };
            if (token) record.token = token;
            pending.set(id, record);
            data = JSON.stringify({ UnsavedChangeId: id });
            break;
          }
          case "DeleteUnsavedChangesById":
            pending.delete(body.get("UnsavedChangeId"));
            data = "{}";
            break;
          case "update": {
            const pendingId = parameters.get("UnsavedChangeId");
            const rows = pending.get(pendingId).rows;
            pending.delete(pendingId);
            const target = parameters.get("documentId");
            const id = fixture.rejectBeforeSave ? "0" : target === "0" ? String(nextDocument++) : target;
            if (id !== "0") {
              const record = { documentId: id, status: "In Progress", version: "1", rows };
              if (savedEvidence) record.modified = `2026-12-17T00:00:00.${String(++modification).padStart(3, "0")}-05:00`;
              documents.set(id, record);
            }
            data = metadata({
              ...(savedEvidence && documents.has(id) ? editorMetadata(documents.get(id)) : {}),
              ClientId: clientId, ObjectDocumentInformation: { DocumentId: id, CurrentVersionStatusName: id === "0" ? "New" : "In Progress" },
              ValidationInfoHTML: fixture.validationError ?? "", WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
            });
            break;
          }
          case "deletedocument":
            documents.delete(parameters.get("documentId"));
            data = metadata({});
            break;
          default:
            assert.fail(`Unexpected SmartCare operation: ${operation}`);
        }
        fixture.afterResponse?.(operation, browser);
        return { url: url.href, status: 200, ok: true, text: async () => data };
      },
    }, { timestamp, approval: legacyApproval });
    activeTab = browser;
    return browser;
  }

  fixture.tab = tab;
  fixture.replaceSession = () => {
    timestamp += "-replacement";
    activeTab.document.querySelector("#BrowserWindowTimeStamp").value = timestamp;
  };
  return fixture;
}

const freshCheckpoint = {
  baseline: JSON.stringify([[signed.documentId, signed.status, signed.version]]),
  inputHash: "a".repeat(64),
};

test("a lost autosave is recovered only after SmartCare returns its filing reference and original rows", async t => {
  const fixture = trainingFixture(t, { pendingEvidence: true });
  fixture.afterResponse = operation => {
    if (operation === "Autosave") {
      fixture.replaceSession();
      throw new TypeError("The autosave response was lost as the session changed.");
    }
  };
  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(interrupted.status, "recovery_required");
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).awaiting, "autosave");
  assert.deepEqual([...fixture.pending.keys()], ["201"]);
  delete fixture.afterResponse;
  const browser = fixture.tab();
  const result = await browser.smartCareFile(diagnosisFile(corrected));
  assert.equal(result.status, "filed");
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, "701"]);
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.events.filter(operation => operation === "DeleteUnsavedChangesById").length, 1);
  assert.equal((await browser.smartCareReadback({ clientId, documentId: "701", diagnoses: corrected })).status, "verified");
});

test("the same pending reference does not authorize discarding changed rows", async t => {
  const fixture = trainingFixture(t, { pendingEvidence: true });
  fixture.afterResponse = operation => {
    if (operation === "Autosave") {
      fixture.pending.get("201").rows[0].severity = "High";
      throw new TypeError("The autosave response was lost.");
    }
  };
  const browser = fixture.tab();
  const result = await browser.smartCareFile(diagnosisFile(diagnoses));
  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /pending item's ordered diagnosis rows differ/);
  assert.equal(fixture.pending.get("201").rows[0].severity, "High");
  assert.equal(fixture.events.includes("DeleteUnsavedChangesById"), false);
  assert.equal(fixture.documents.size, 1);
});

test("read-only validation accepts an existing exact draft without recording ownership", async t => {
  const fixture = trainingFixture(t, { savedEvidence: true });
  fixture.documents.set("701", { documentId: "701", status: "In Progress", version: "1", rows: structuredClone(diagnoses) });
  const saved = structuredClone([...fixture.documents]);
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));
  assert.deepEqual(structuredClone(result), { status: "already_filed", clientId, documentId: "701" });
  assert.ok(fixture.events.includes("validatedocument"));
  assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...fixture.documents], saved);
  assert.equal(fixture.storage.size, 0);

  fixture.readOnlyValidationError = "Unsigned validation failed.";
  assert.equal((await browser.smartCareFile(diagnosisFile(diagnoses))).status, "filing_blocked");
  assert.deepEqual([...fixture.documents], saved);
  assert.equal(fixture.storage.size, 0);
});

test("a lost final save can satisfy matching input through independent read-only validation", async t => {
  const fixture = trainingFixture(t, { savedEvidence: true });
  fixture.afterResponse = operation => {
    if (operation === "update") throw new TypeError("The final save response was lost.");
  };
  const browser = fixture.tab();
  assert.equal((await browser.smartCareFile(diagnosisFile(diagnoses))).status, "recovery_required");
  delete fixture.afterResponse;
  const before = fixture.events.length;
  const checkpoint = fixture.storage.get(checkpointKey);

  assert.deepEqual(structuredClone(await browser.smartCareFile(diagnosisFile(diagnoses))), {
    status: "already_filed", clientId, documentId: "701",
  });
  assert.equal((await browser.smartCareFile(diagnosisFile(corrected))).status, "recovery_required");
  // After operator review, the same verifier can accept a matching clinician-corrected draft.
  fixture.documents.get("701").rows.splice(1, 1);
  assert.deepEqual(structuredClone(await browser.smartCareFile(diagnosisFile(corrected))), {
    status: "already_filed", clientId, documentId: "701",
  });
  assert.equal(fixture.storage.get(checkpointKey), checkpoint);
  assert.deepEqual(fixture.events.slice(before).filter(operation => writeOperations.has(operation)), []);
});

for (const outcome of ["success", "rejected update", "lost update receipt"]) {
  test(`an in-place correction preserves the document ID after a ${outcome}`, async t => {
    const fixture = trainingFixture(t, { pendingEvidence: true, savedEvidence: true });
    const browser = fixture.tab();
    assert.equal((await browser.smartCareFile(diagnosisFile(diagnoses))).status, "filed");
    if (outcome === "rejected update") fixture.validationError = "The server rejected the correction.";
    fixture.afterResponse = operation => {
      if (operation !== "update") return;
      delete fixture.validationError;
      delete fixture.afterResponse;
      if (outcome === "lost update receipt") throw new TypeError("The correction response was lost.");
    };
    let result = await browser.smartCareFile(diagnosisFile(corrected));
    if (outcome === "lost update receipt") {
      assert.equal(result.status, "recovery_required");
      const start = fixture.events.length;
      result = await browser.smartCareFile(diagnosisFile(corrected));
      assert.ok(fixture.events.slice(start).includes("validatedocument"));
      assert.deepEqual(fixture.events.slice(start).filter(operation => writeOperations.has(operation)), []);
    }
    const rejected = outcome === "rejected update";
    assert.equal(result.status, rejected ? "filing_failed" : "filed", result.reason);
    const stored = await browser.smartCareReadback({
      clientId, documentId: "701", diagnoses: rejected ? diagnoses : corrected, allDates: true,
    });
    assert.equal(stored.status, "verified");
    assert.deepEqual([...fixture.documents.keys()], [signed.documentId, "701"]);
    assert.equal(fixture.pending.size, 0);
    assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).amendment, undefined);
  });
}

test("a clinician's edit after a rejected correction prevents automatic restoration", async t => {
  const fixture = trainingFixture(t, { pendingEvidence: true, savedEvidence: true });
  const browser = fixture.tab();
  assert.equal((await browser.smartCareFile(diagnosisFile(diagnoses))).status, "filed");
  fixture.validationError = "The server rejected the correction.";
  fixture.afterResponse = operation => {
    if (operation !== "update") return;
    fixture.documents.get("701").rows[0].severity = "High";
    fixture.documents.get("701").modified = "2026-12-17T00:01:00.000-05:00";
    delete fixture.afterResponse;
  };
  const start = fixture.events.length;
  const result = await browser.smartCareFile(diagnosisFile(corrected));
  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /changed after SmartCare acknowledged/);
  assert.equal(fixture.events.slice(start).filter(operation => operation === "update").length, 1);
  assert.equal(fixture.documents.get("701").rows[0].severity, "High");
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).amendment.phase, "rejected");
});

for (const [description, raw] of [
  ["broken JSON", "{"],
  ["an empty string", ""],
  ["JSON null", "null"],
  ["JSON false", "false"],
  ["a missing starting state", JSON.stringify({ inputHash: freshCheckpoint.inputHash })],
  ["an invalid starting state", JSON.stringify({ ...freshCheckpoint, baseline: "null" })],
  ["an invalid saved ID", JSON.stringify({ ...freshCheckpoint, documentId: "0" })],
  ["an autosave receipt and an unconfirmed autosave", JSON.stringify({ ...freshCheckpoint, awaiting: "autosave", pendingId: "201" })],
  ["a finished filing without validation evidence", JSON.stringify({ ...freshCheckpoint, documentId: "701", finished: true })],
]) {
  test(`filing preserves a damaged checkpoint containing ${description}`, async t => {
    const fixture = trainingFixture(t);
    fixture.storage.set(checkpointKey, raw);

    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "recovery_required");
    assert.match(result.reason, /filing checkpoint/);
    assert.deepEqual([...fixture.storage], [[checkpointKey, raw]]);
    assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), []);
    assert.deepEqual([...fixture.documents.values()], [signed]);
    assert.equal(fixture.pending.size, 0);
  });
}

test("filing stops when the browser will not allow it to read an existing checkpoint", async t => {
  const fixture = trainingFixture(t);
  const raw = JSON.stringify({ ...freshCheckpoint, awaiting: "autosave" });
  fixture.storage.set(checkpointKey, raw);
  const browser = fixture.tab();
  browser.localStorage.getItem = () => {
    throw new DOMException("Storage access denied.", "SecurityError");
  };

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /filing checkpoint/);
  assert.deepEqual([...fixture.storage], [[checkpointKey, raw]]);
  assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...fixture.documents.values()], [signed]);
  assert.equal(fixture.pending.size, 0);
});

test("filing can retry after storage rejected the first checkpoint", async t => {
  const fixture = trainingFixture(t);
  fixture.beforeRecord = () => {
    throw new DOMException("Storage quota exceeded.", "QuotaExceededError");
  };
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "preflight_failed");
  assert.match(result.reason, /filing checkpoint/);
  assert.equal(fixture.storage.size, 0);
  assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...fixture.documents.values()], [signed]);
  assert.equal(fixture.pending.size, 0);

  delete fixture.beforeRecord;
  const retry = await browser.smartCareFile(diagnosisFile(diagnoses));
  assert.equal(retry.status, "filed");
  const readback = await browser.smartCareReadback({ clientId, documentId: retry.documentId, diagnoses, allDates: true });
  assert.equal(readback.status, "verified");
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, retry.documentId]);
  assert.equal(fixture.pending.size, 0);
});

for (const [description, phase, validationError] of [
  ["autosave acknowledgement", "autosave"],
  ["validated final save acknowledgement", "save"],
  ["final save acknowledgement with a validation error", "save", "SmartCare rejected the diagnoses."],
]) {
  test(`filing stops if the browser cannot store the ${description}`, async t => {
    const fixture = trainingFixture(t);
    fixture.validationError = validationError;
    const receivingAutosave = phase === "autosave";
    let durableCheckpoint;
    fixture.beforeRecord = attempt => {
      const receipt = receivingAutosave ? attempt.pendingId : attempt.documentId;
      if (!receipt) return;
      durableCheckpoint = fixture.storage.get(checkpointKey);
      throw new DOMException("Storage quota exceeded.", "QuotaExceededError");
    };

    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "recovery_required");
    assert.equal(result.documentId, undefined);
    assert.equal(result.pendingReviewId, undefined);
    assert.match(result.reason, /filing checkpoint/);
    const checkpoint = JSON.parse(durableCheckpoint);
    assert.equal(checkpoint.awaiting, phase);
    assert.equal(checkpoint.pendingId, receivingAutosave ? undefined : "201");
    assert.equal(checkpoint.documentId, undefined);
    assert.equal(fixture.events.at(-1), receivingAutosave ? "Autosave" : "update");
    assert.deepEqual([...fixture.storage], [[checkpointKey, durableCheckpoint]]);
    const documents = structuredClone([...fixture.documents.values()]);
    const pending = structuredClone([...fixture.pending.values()]);
    assert.deepEqual(documents.map(document => document.documentId), receivingAutosave ? ["600"] : ["600", "701"]);
    assert.deepEqual(pending.map(item => item.id), receivingAutosave ? ["201"] : []);

    delete fixture.beforeRecord;
    const reopened = fixture.tab();
    const beforeRetry = fixture.events.length;
    for (const rows of [diagnoses, corrected]) {
      const retried = await reopened.smartCareFile(diagnosisFile(rows));
      assert.equal(retried.status, "recovery_required");
      assert.match(retried.reason, receivingAutosave ? /no verified SmartCare pending item ID/ : /without a confirmed outcome/);
    }
    assert.deepEqual(fixture.events.slice(beforeRetry).filter(operation => writeOperations.has(operation)), []);
    assert.deepEqual([...fixture.storage], [[checkpointKey, durableCheckpoint]]);
    assert.deepEqual([...fixture.documents.values()], documents);
    assert.deepEqual([...fixture.pending.values()], pending);
    if (!receivingAutosave) {
      const readback = await reopened.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
      assert.equal(readback.status, "verified");
    }
  });
}

test("a saved legacy checkpoint works without row details or a version when SmartCare confirms the draft", async t => {
  const fixture = trainingFixture(t);
  const browser = fixture.tab();
  const filed = await browser.smartCareFile(diagnosisFile(diagnoses));
  assert.equal(filed.status, "filed");
  const checkpoint = JSON.parse(fixture.storage.get(checkpointKey));
  delete checkpoint.diagnosisRows;
  delete checkpoint.documentVersion;
  fixture.storage.set(checkpointKey, JSON.stringify(checkpoint));
  const writes = fixture.events.filter(operation => writeOperations.has(operation));

  const rerun = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(rerun.status, "already_filed");
  assert.equal(rerun.documentId, filed.documentId);
  assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), writes);
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, filed.documentId]);
  assert.equal(fixture.pending.size, 0);
});

test("a pending-only legacy restoration proceeds after SmartCare confirms the item is absent", async t => {
  const fixture = trainingFixture(t);
  fixture.afterRecord = attempt => {
    if (attempt.pendingId) fixture.replaceSession();
  };
  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(interrupted.status, "recovery_required");
  delete fixture.afterRecord;
  const checkpoint = JSON.parse(fixture.storage.get(checkpointKey));
  checkpoint.restoring = true;
  delete checkpoint.diagnosisRows;
  const legacyCheckpoint = JSON.stringify(checkpoint);
  fixture.storage.set(checkpointKey, legacyCheckpoint);

  const reopened = fixture.tab();
  const events = fixture.events.length;
  const blocked = await reopened.smartCareFile(diagnosisFile(corrected));

  assert.equal(blocked.status, "recovery_required");
  assert.equal(blocked.pendingReviewId, checkpoint.pendingId);
  assert.deepEqual([...fixture.storage], [[checkpointKey, legacyCheckpoint]]);
  assert.deepEqual([...fixture.pending.keys()], [checkpoint.pendingId]);
  assert.deepEqual(fixture.events.slice(events).filter(operation => writeOperations.has(operation)), []);

  // The earlier script recorded restoration before sending its discard request.
  fixture.pending.delete(checkpoint.pendingId);
  const retried = await reopened.smartCareFile(diagnosisFile(corrected));
  assert.equal(retried.status, "filed");
  const readback = await reopened.smartCareReadback({
    clientId, documentId: retried.documentId, diagnoses: corrected, allDates: true,
  });
  assert.equal(readback.status, "verified");
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, retried.documentId]);
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.events.includes("DeleteUnsavedChangesById"), false);
});

async function leaveRecordedSave(fixture) {
  fixture.afterRecord = attempt => {
    if (attempt.documentId && !attempt.finished) fixture.replaceSession();
  };
  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.documentId, "701");
  delete fixture.afterRecord;
}

test("a final save receipt survives a context change before readback", async t => {
  const fixture = trainingFixture(t);
  fixture.afterResponse = operation => {
    if (operation === "update") fixture.replaceSession();
  };

  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.documentId, "701");
  assert.equal(fixture.events.at(-1), "update");
  delete fixture.afterResponse;
  const browser = fixture.tab();
  const retry = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(retry.status, "filed");
  assert.equal(retry.documentId, "702");
  const stored = await browser.smartCareReadback({ clientId, documentId: retry.documentId, diagnoses: corrected, allDates: true });
  assert.equal(stored.status, "verified");
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, retry.documentId]);
  assert.equal(fixture.pending.size, 0);
});

test("an unconfirmed final save preserves the draft on identical and corrected retries", async t => {
  const fixture = trainingFixture(t);
  fixture.afterResponse = operation => {
    if (operation === "update") throw new TypeError("Failed to fetch");
  };

  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.clientId, clientId);
  assert.equal(interrupted.documentId, undefined);
  const recorded = [...fixture.storage.entries()];
  assert.equal(recorded.length, 1);
  const attempt = JSON.parse(recorded[0][1]);
  assert.equal(attempt.awaiting, "save");
  assert.equal(attempt.pendingId, "201");
  assert.equal(attempt.documentId, undefined);
  assert.equal(fixture.pending.size, 0);

  const browser = fixture.tab();
  const readbackInput = { clientId, documentId: "701", diagnoses, allDates: true };
  assert.equal((await browser.smartCareReadback(readbackInput)).status, "verified");
  assert.match(interrupted.reason, /evidence linking the saved document to this filing attempt/);

  const identical = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(identical.status, "recovery_required");
  assert.equal(identical.documentId, undefined);
  assert.match(identical.reason, /evidence linking the saved document to this filing attempt/);
  assert.match(identical.reason, /New or changed Diagnosis Document entries: 701 \(In Progress, version 1\)/);
  assert.match(identical.reason, /Unsaved Changes items on this chart: none/);
  assert.deepEqual([...fixture.storage.entries()], recorded);
  assert.equal(fixture.pending.size, 0);

  const unrelated = { id: "81", client: clientId, screen: "978", documentId: "0" };
  fixture.pending.set(unrelated.id, unrelated);

  const retry = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(retry.status, "recovery_required");
  assert.equal(retry.documentId, undefined);
  assert.match(retry.reason, /evidence linking the saved document to this filing attempt/);
  assert.match(retry.reason, /Unsaved Changes items on this chart: 81/);
  assert.deepEqual([...fixture.storage.entries()], recorded);
  assert.deepEqual([...fixture.pending.values()], [unrelated]);
  const stored = await browser.smartCareReadback(readbackInput);
  assert.equal(stored.status, "verified");
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed, { documentId: "701", status: "In Progress", version: "1" }]);
  const writes = ["new", "InsertCustomGrid", "Autosave", "update", "deletedocument", "DeleteUnsavedChangesById"];
  const operationsAfterSave = fixture.events.slice(fixture.events.indexOf("update") + 1);
  assert.deepEqual(operationsAfterSave.filter(operation => writes.includes(operation)), []);
});

test("retry preserves the saved draft if clinician pending work appears during its readback", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  fixture.afterResponse = operation => {
    if (operation === "editor") {
      fixture.pending.set("81", { id: "81", client: clientId, screen: "978", documentId: "701" });
    }
  };

  const browser = fixture.tab();
  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /pending work/);
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  assert.deepEqual([...fixture.pending.keys()], ["81"]);
  assert.equal(fixture.events.includes("deletedocument"), false);
});

for (const rerun of [false, true]) {
  test(`a ${rerun ? "rerun" : "fresh filing"} stops if the saved rows change during its final pending-work check`, async t => {
    const fixture = trainingFixture(t);
    const browser = fixture.tab();
    if (rerun) assert.equal((await browser.smartCareFile(diagnosisFile(diagnoses))).status, "filed");
    const requestStart = fixture.events.length;
    fixture.afterResponse = operation => {
      if (operation === "GetUnsavedChangesList" && fixture.events.slice(requestStart).includes("editor")) {
        fixture.documents.get("701").rows[0].severity = "High";
        delete fixture.afterResponse;
      }
    };

    const result = await browser.smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "recovery_required");
    assert.equal(result.documentId, "701");
    assert.match(result.reason, /ordered diagnosis rows differ/);
    assert.equal(fixture.documents.get("701").version, "1");
    assert.equal(fixture.documents.get("701").rows[0].severity, "High");
    assert.equal(Boolean(JSON.parse(fixture.storage.get(checkpointKey)).finished), rerun);
    const requests = fixture.events.slice(requestStart);
    const finalPendingRead = requests.lastIndexOf("GetUnsavedChangesList");
    assert.deepEqual(requests.slice(finalPendingRead + 1).filter(operation => writeOperations.has(operation)), []);
  });
}

test("an authentication failure during saved-draft readback leaves the attempt available to retry", async t => {
  const fixture = trainingFixture(t);
  fixture.beforeResponse = operation => {
    if (operation === "editor") {
      delete fixture.beforeResponse;
      return 401;
    }
  };

  const browser = fixture.tab();
  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.reason, "SmartCare rejected the browser session.");
  assert.equal(result.operation, "document_editor");
  assert.equal(result.documentId, "701");
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  assert.equal(fixture.storage.size, 1);
  assert.equal(fixture.events.includes("deletedocument"), false);
});

test("an incomplete readback preserves a validated save for independent verification on retry", async t => {
  const fixture = trainingFixture(t);
  fixture.beforeResponse = operation => {
    if (operation === "editor") {
      delete fixture.beforeResponse;
      return 503;
    }
  };

  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.documentId, "701");
  const browser = fixture.tab();
  const retry = await browser.smartCareFile(diagnosisFile(diagnoses));
  assert.equal(retry.status, "already_filed");
  assert.equal(retry.documentId, "701");
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(Array.from(listed.documents, row => row.documentId), ["600", "701"]);
});

test("a corrected retry preserves a saved draft whose version advanced with the same rows", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  fixture.documents.get("701").version = "2";

  const browser = fixture.tab();
  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  assert.equal(stored.document.version, "2");
  assert.equal(fixture.events.includes("deletedocument"), false);
});

test("a corrected retry preserves a draft whose version advances between the Documents list and editor read", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  const journal = [...fixture.storage];
  fixture.beforeResponse = operation => {
    if (operation === "editor") {
      fixture.documents.get("701").version = "2";
      delete fixture.beforeResponse;
    }
  };
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /version changed/);
  assert.deepEqual([...fixture.storage], journal);
  assert.equal(fixture.events.includes("deletedocument"), false);
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  assert.equal(stored.document.version, "2");
});

test("a retry does not restore a draft if the signed-in operator changes during preflight", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  const browser = fixture.tab();
  browser.ApplicationLoggedInUserID = "2";
  fixture.afterResponse = operation => {
    if (operation === "ICDTenDiagnosisDocumentHandler.ashx") browser.ApplicationLoggedInUserID = "1";
  };

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "session_unavailable");
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  assert.equal(fixture.events.includes("deletedocument"), false);
  assert.equal(fixture.storage.size, 1);
});

for (const boundary of ["before the first write", "after a grid insert", "after recording the save"]) {
  test(`a corrected retry files only the requested rows after interruption ${boundary}`, async t => {
    const fixture = trainingFixture(t);
    const browser = fixture.tab();
    let interrupted = false;
    fixture.afterRecord = attempt => {
      if (boundary === "before the first write" ||
          (boundary === "after recording the save" && attempt.documentId)) {
        fixture.replaceSession();
        interrupted = true;
      }
    };
    fixture.beforeResponse = operation => {
      if (operation === "new") assert.equal(fixture.storage.size, 1, "Record the attempt before writing to SmartCare.");
    };
    fixture.afterResponse = operation => {
      if (boundary === "after a grid insert" && operation === "InsertCustomGrid") {
        browser.ClientID = "14816";
        interrupted = true;
      }
    };

    const first = await browser.smartCareFile(diagnosisFile(diagnoses));

    assert.equal(interrupted, true);
    assert.equal(first.status, "recovery_required");
    assert.equal(fixture.storage.size, 1);
    assert.equal(fixture.events.includes("new"), boundary !== "before the first write");
    assert.equal(fixture.pending.size, 0);
    assert.equal(fixture.documents.size, boundary === "after recording the save" ? 2 : 1);
    delete fixture.afterRecord;
    delete fixture.afterResponse;

    const reopened = fixture.tab();
    const retry = await reopened.smartCareFile(diagnosisFile(corrected));

    assert.equal(retry.status, "filed");
    assert.equal(retry.documentId, boundary === "after recording the save" ? "702" : "701");
    const stored = await reopened.smartCareReadback({
      clientId, documentId: retry.documentId, diagnoses: corrected, allDates: true,
    });
    assert.equal(stored.status, "verified");
    assert.equal(stored.document.status, "In Progress");
    assert.deepEqual(Array.from(stored.diagnoses, row => row.icd10), ["F33.1", "Z59.00"]);
    const list = await reopened.smartCareReadback({ clientId, allDates: true });
    assert.deepEqual(structuredClone(list.documents), [signed, { documentId: retry.documentId, status: "In Progress", version: "1" }]);
    assert.equal(fixture.pending.size, 0);
  });
}

for (const changed of [false, true]) {
  test(`a corrected retry preserves a recorded autosave ${changed ? "edited under the same ID" : "with identity-only evidence"}`, async t => {
    const fixture = trainingFixture(t);
    fixture.afterRecord = attempt => {
      if (attempt.pendingId) fixture.replaceSession();
    };
    const first = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
    assert.equal(first.status, "recovery_required");
    delete fixture.afterRecord;
    if (changed) fixture.pending.get("201").rows[0].severity = "High";
    const pending = structuredClone([...fixture.pending]);
    const journal = [...fixture.storage];
    const events = fixture.events.length;
    const browser = fixture.tab();

    const result = await browser.smartCareFile(diagnosisFile(corrected));

    assert.equal(result.status, "recovery_required");
    assert.match(result.reason, /pending item 201.*contents or version/);
    assert.deepEqual([...fixture.pending], pending);
    assert.deepEqual([...fixture.storage], journal);
    assert.equal(fixture.events.slice(events).some(operation =>
      ["deletedocument", "DeleteUnsavedChangesById", "new", "update"].includes(operation)), false);
    const listed = await browser.smartCareReadback({ clientId, allDates: true });
    assert.deepEqual(structuredClone(listed.documents), [signed]);
  });
}

for (const change of ["edited rows", "signed", "incomplete draft readback", "incomplete Documents list", "unrelated pending edit"]) {
  test(`a corrected retry preserves the chart when recovery encounters ${change}`, async t => {
    const fixture = trainingFixture(t);
    await leaveRecordedSave(fixture);
    const draft = fixture.documents.get("701");
    if (change === "edited rows") draft.rows[0].severity = "High";
    if (change === "signed") draft.status = "Signed";
    if (change === "incomplete draft readback") {
      fixture.beforeResponse = operation => {
        if (operation === "editor") return 503;
      };
    }
    if (change === "incomplete Documents list") {
      fixture.afterResponse = operation => {
        if (operation === "ICDTenDiagnosisDocumentHandler.ashx") fixture.incompleteList = true;
      };
    }
    if (change === "unrelated pending edit") {
      fixture.pending.set("81", { id: "81", client: "14816", screen: "978", documentId: "0" });
    }
    const pending = [...fixture.pending.values()];
    const browser = fixture.tab();
    const eventCount = fixture.events.length;

    const result = await browser.smartCareFile(diagnosisFile(corrected));

    assert.equal(result.status, "recovery_required");
    assert.equal(result.documentId, "701");
    assert.equal(fixture.storage.size, 1);
    assert.deepEqual([...fixture.pending.values()], pending);
    assert.equal(fixture.events.slice(eventCount).some(operation =>
      ["deletedocument", "DeleteUnsavedChangesById", "new"].includes(operation)), false);
    delete fixture.beforeResponse;
    delete fixture.incompleteList;
    const listed = await browser.smartCareReadback({ clientId, allDates: true });
    assert.deepEqual(Array.from(listed.documents, row => [row.documentId, row.status]), [
      ["600", "Signed"], ["701", change === "signed" ? "Signed" : "In Progress"],
    ]);
    if (change !== "signed") {
      const rows = change === "edited rows" ? [{ ...diagnoses[0], severity: "High" }, ...diagnoses.slice(1)] : diagnoses;
      const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses: rows, allDates: true });
      assert.equal(stored.status, "verified");
    }
  });
}

test("failed validation rolls back the new draft and independently checks both starting lists", async t => {
  const fixture = trainingFixture(t);
  fixture.validationError = "The scratch diagnosis failed validation.";
  const browser = fixture.tab();

  const failed = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(failed.status, "filing_failed");
  assert.equal(failed.reason, "SmartCare did not establish successful unsigned validation.");
  const deletion = fixture.events.indexOf("deletedocument");
  assert.ok(fixture.events.includes("update") && deletion > fixture.events.indexOf("update"));
  const restorationChecks = fixture.events.slice(deletion + 1);
  assert.ok(restorationChecks.includes("FilterListPageData"));
  assert.ok(restorationChecks.includes("GetUnsavedChangesList"));
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed]);
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.storage.size, 0);
});

test("a retry stops when the recorded draft is missing from the Documents list", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  fixture.omittedDocumentId = "701";
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.documentId, "701");
  assert.equal(fixture.storage.size, 1);
  delete fixture.omittedDocumentId;
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(Array.from(listed.documents, row => row.documentId), ["600", "701"]);
});

test("a corrected retry preserves a pending draft after the autosave response is lost", async t => {
  const fixture = trainingFixture(t);
  fixture.afterResponse = operation => {
    if (operation === "Autosave") throw new TypeError("The autosave response was lost.");
  };
  const browser = fixture.tab();

  const interrupted = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(interrupted.status, "recovery_required");
  assert.equal(fixture.storage.size, 1);
  const [[key, recorded]] = fixture.storage;
  assert.equal(key, "psyrin:filing:v1:1:14815");
  const attempt = JSON.parse(recorded);
  assert.equal(attempt.awaiting, "autosave");
  assert.equal(attempt.pendingId, undefined);
  assert.equal(attempt.documentId, undefined);
  assert.deepEqual(attempt.diagnosisRows, [
    ["F33.1", "Primary", "Medium"], ["F41.1", "Additional", ""], ["Z59.00", "Provisional", ""],
  ]);
  assert.equal(fixture.events.includes("update"), false);
  const pending = structuredClone([...fixture.pending.values()]);
  assert.deepEqual(pending, [{
    id: "201", client: clientId, screen: "978", documentId: "0",
    rows: [diagnoses[0], { ...diagnoses[1], severity: "" }, { ...diagnoses[2], severity: "" }],
  }]);
  const starting = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(starting.documents), [signed]);
  delete fixture.afterResponse;

  const reopened = fixture.tab();
  const eventCount = fixture.events.length;
  const identical = await reopened.smartCareFile(diagnosisFile(diagnoses));
  assert.equal(identical.status, "recovery_required");
  assert.equal(reopened.document.querySelector("dialog"), null);

  const retry = await reopened.smartCareFile(diagnosisFile(corrected));

  assert.equal(retry.status, "recovery_required");
  assert.match(retry.reason, /autosave.*pending item ID/i);
  assert.equal(retry.pendingReviewId, undefined);
  assert.match(retry.reason, /New or changed Diagnosis Document entries: none/);
  assert.match(retry.reason, /Unsaved Changes items on this chart: 201/);
  const warning = reopened.document.querySelector("dialog[open]");
  assert.match(warning.querySelector("h2").textContent, /differs from the filing checkpoint/);
  assert.deepEqual(Array.from(warning.querySelectorAll("li"), item => item.textContent), ["Removed F41.1 (Additional)."]);
  warning.querySelector("button").click();
  assert.equal(reopened.document.querySelector("dialog"), null);
  assert.deepEqual([...fixture.storage], [[key, recorded]]);
  assert.deepEqual([...fixture.pending.values()], pending);
  const writes = ["new", "InsertCustomGrid", "Autosave", "DeleteUnsavedChangesById", "update", "deletedocument"];
  assert.deepEqual(fixture.events.slice(eventCount).filter(operation => writes.includes(operation)), []);
  const listed = await reopened.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed]);

  delete attempt.diagnosisRows;
  const legacyCheckpoint = JSON.stringify(attempt);
  fixture.storage.set(key, legacyCheckpoint);
  const legacyRetry = await reopened.smartCareFile(diagnosisFile(corrected));
  assert.equal(legacyRetry.status, "recovery_required");
  assert.match(reopened.document.querySelector("dialog[open] li").textContent, /no verified row details/);
  assert.deepEqual([...fixture.storage], [[key, legacyCheckpoint]]);
  assert.deepEqual([...fixture.pending.values()], pending);
  assert.deepEqual(fixture.events.slice(eventCount).filter(operation => writes.includes(operation)), []);
});

test("a verified older checkpoint warns about changed diagnoses and order using saved readback", async t => {
  const fixture = trainingFixture(t);
  const browser = fixture.tab();
  const filed = await browser.smartCareFile(diagnosisFile(corrected));
  assert.equal(filed.status, "filed");
  const [[key, recorded]] = fixture.storage;
  const attempt = JSON.parse(recorded);
  delete attempt.diagnosisRows;
  fixture.storage.set(key, JSON.stringify(attempt));
  const checkpoint = [...fixture.storage];
  const documents = structuredClone([...fixture.documents]);
  const events = fixture.events.length;

  const changed = await browser.smartCareFile(diagnosisFile([
    { ...diagnoses[0], severity: "High" }, diagnoses[1], diagnoses[2],
  ]));
  assert.equal(changed.status, "draft_conflict");
  assert.deepEqual(Array.from(browser.document.querySelectorAll("dialog[open] li"), item => item.textContent), [
    "F33.1 changed from Primary with Medium severity to Primary with High severity.",
    "Added F41.1 (Additional).",
  ]);

  const reordered = await browser.smartCareFile(diagnosisFile([...corrected].reverse()));
  assert.equal(reordered.status, "draft_conflict");
  assert.deepEqual(Array.from(browser.document.querySelectorAll("dialog[open] li"), item => item.textContent), [
    "Diagnosis order changed from F33.1, Z59.00 to Z59.00, F33.1.",
  ]);
  assert.deepEqual([...fixture.storage], checkpoint);
  assert.deepEqual([...fixture.documents], documents);
  assert.equal(fixture.pending.size, 0);
  const writes = ["new", "InsertCustomGrid", "Autosave", "DeleteUnsavedChangesById", "update", "deletedocument"];
  assert.deepEqual(fixture.events.slice(events).filter(operation => writes.includes(operation)), []);
});

test("a corrected retry stops when the recorded autosave is missing from Unsaved Changes", async t => {
  const fixture = trainingFixture(t);
  fixture.afterRecord = attempt => {
    if (attempt.pendingId) fixture.replaceSession();
  };
  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(interrupted.status, "recovery_required");
  delete fixture.afterRecord;
  fixture.omittedPendingId = "201";
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.equal(fixture.storage.size, 1);
  assert.deepEqual([...fixture.pending.keys()], ["201"]);
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed]);
});

test("a corrected retry files after the operator discards the recorded pending item", async t => {
  const fixture = trainingFixture(t);
  fixture.afterRecord = attempt => {
    if (attempt.pendingId) fixture.replaceSession();
  };
  await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  delete fixture.afterRecord;
  const browser = fixture.tab();
  const input = diagnosisFile(corrected);
  const review = await browser.smartCareFile(input);
  assert.equal(review.status, "recovery_required");
  assert.equal(review.pendingReviewId, "201");

  const options = { confirmedDiscardedPendingId: review.pendingReviewId };
  const stillPending = await browser.smartCareFile(input, options);
  assert.equal(stillPending.status, "recovery_required");
  assert.equal(fixture.pending.size, 1);

  fixture.pending.delete(review.pendingReviewId); // The operator discards the item in SmartCare.
  const unconfirmed = await browser.smartCareFile(input, { confirmedDiscardedPendingId: "999" });
  assert.equal(unconfirmed.status, "recovery_required");

  const unrelated = { id: "81", client: clientId, screen: "978", documentId: "0" };
  fixture.pending.set(unrelated.id, unrelated);
  const blocked = await browser.smartCareFile(input, options);
  assert.equal(blocked.status, "recovery_required");
  assert.deepEqual([...fixture.pending.values()], [unrelated]);
  fixture.pending.delete(unrelated.id);

  const retry = await browser.smartCareFile(input, options);

  assert.equal(retry.status, "filed");
  const stored = await browser.smartCareReadback({ clientId, documentId: retry.documentId, diagnoses: corrected, allDates: true });
  assert.equal(stored.status, "verified");
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, retry.documentId]);
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.events.includes("DeleteUnsavedChangesById"), false);
});

test("the panel keeps pending review available when the operator returns from the editor", { timeout: 5000 }, async t => {
  const fixture = trainingFixture(t);
  fixture.afterRecord = attempt => {
    if (attempt.pendingId) fixture.replaceSession();
  };
  await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  delete fixture.afterRecord;
  const browser = fixture.tab();
  const panel = loadPanel(browser);
  const form = panel.querySelector("form");
  const file = panel.querySelector('input[type="file"]');
  const approval = panel.querySelector("#chart-reviewed");
  const recovery = panel.querySelector("#recovery");
  const window = form.ownerDocument.defaultView;
  Object.defineProperty(file, "files", { value: [diagnosisFile(corrected)] });
  approval.checked = true;

  const available = new Promise(resolve => {
    const observer = new window.MutationObserver(() => {
      if (recovery.hidden) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(recovery, { attributes: true, attributeFilter: ["hidden"] });
  });
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await available;
  assert.equal(panel.querySelector("dialog").open, false);
  assert.match(panel.querySelector("#run-status").textContent, /Recovery required/);
  const changes = panel.querySelector("#checkpoint-changes");
  assert.equal(changes.hidden, false);
  assert.match(changes.textContent, /Removed F41\.1/);
  assert.match(recovery.textContent, /201/);

  fixture.pending.delete("201");
  browser.CurrentHistoryId = "3";
  browser.globalBannerTabIndex = "1";
  form.dispatchEvent(new window.Event("change"));

  assert.equal(approval.checked, false);
  assert.equal(recovery.hidden, false);
  assert.equal(panel.querySelector("#discard-confirmed").checked, false);
});

test("an explicit validation rejection with no saved draft or remaining autosave confirms the starting state", async t => {
  const fixture = trainingFixture(t);
  fixture.rejectBeforeSave = true;
  fixture.validationError = "Validation rejected the new draft.";
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "filing_failed");
  assert.equal(result.reason, "SmartCare did not establish successful unsigned validation.");
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed]);
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.storage.size, 0);
});

test("a retry can finish restoration after the session drops during deletion of a recorded draft", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  fixture.afterResponse = operation => {
    if (operation === "deletedocument") fixture.replaceSession();
  };

  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(corrected));

  assert.equal(interrupted.status, "recovery_required");
  assert.equal(fixture.storage.size, 1);
  const browser = fixture.tab();
  const startingState = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(startingState.documents), [signed]);

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "filed");
  assert.equal(result.documentId, "702");
  const stored = await browser.smartCareReadback({ clientId, documentId: "702", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  assert.equal(fixture.pending.size, 0);
});

for (const change of ["version", "diagnoses"]) {
  test(`recovery preserves a draft whose ${change} changed during the Unsaved Changes read`, async t => {
    const fixture = trainingFixture(t);
    await leaveRecordedSave(fixture);
    const browser = fixture.tab();
    const journal = [...fixture.storage];
    const firstRetryRequest = fixture.events.length;
    const expectedRows = change === "version" ? diagnoses : [
      { ...diagnoses[0], severity: "High" }, ...diagnoses.slice(1),
    ];
    fixture.afterResponse = operation => {
      if (operation !== "GetUnsavedChangesList") return;
      if (!fixture.events.slice(firstRetryRequest).includes("editor")) return;
      const draft = fixture.documents.get("701");
      if (change === "version") draft.version = "2";
      else draft.rows[0].severity = "High";
      delete fixture.afterResponse;
    };

    const result = await browser.smartCareFile(diagnosisFile(corrected));

    assert.equal(result.status, "recovery_required");
    assert.equal(result.documentId, "701");
    assert.match(result.reason, change === "version" ? /version/ : /diagnosis rows/);
    assert.deepEqual([...fixture.storage], journal);
    assert.deepEqual(fixture.events.slice(firstRetryRequest).filter(operation => writeOperations.has(operation)), []);
    const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses: expectedRows, allDates: true });
    assert.equal(stored.status, "verified");
    assert.equal(stored.document.version, change === "version" ? "2" : "1");
    const listed = await browser.smartCareReadback({ clientId, allDates: true });
    assert.deepEqual(structuredClone(listed.documents), [signed, structuredClone(stored.document)]);
    assert.equal(fixture.pending.size, 0);
  });
}

test("a corrected retry stops before deletion if another draft appears during the pending-work check", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  const journal = [...fixture.storage];
  const requestStart = fixture.events.length;
  const otherDraft = { documentId: "700", status: "In Progress", version: "1", rows: corrected };
  fixture.afterResponse = operation => {
    if (operation === "GetUnsavedChangesList") {
      fixture.documents.set(otherDraft.documentId, otherDraft);
      delete fixture.afterResponse;
    }
  };

  const result = await fixture.tab().smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /differs from the recorded starting state/);
  assert.deepEqual([...fixture.documents.keys()], [signed.documentId, "701", otherDraft.documentId]);
  assert.deepEqual(fixture.documents.get(otherDraft.documentId), otherDraft);
  assert.deepEqual([...fixture.storage], journal);
  assert.deepEqual(fixture.events.slice(requestStart).filter(operation => writeOperations.has(operation)), []);
});

test("a successful-looking delete response cannot authorize filing while the original draft still exists", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  const browser = fixture.tab();
  const fetch = browser.fetch;
  const attemptedDeletes = [];
  browser.fetch = async (url, options) => {
    if (options.body.get("action") !== "deletedocument") return fetch(url, options);
    attemptedDeletes.push(options.body.get("requestParametersValues"));
    return { url: url.href, status: 200, ok: true, text: async () => metadata({}) };
  };
  const firstRetryRequest = fixture.events.length;

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.documentId, "701");
  assert.match(result.reason, /did not confirm restoration/);
  assert.equal(attemptedDeletes.length, 1);
  assert.match(attemptedDeletes[0], /^documentId=701\^/);
  assert.deepEqual(fixture.events.slice(firstRetryRequest).filter(operation => writeOperations.has(operation)), []);
  assert.equal(fixture.storage.size, 1);
  const stored = await browser.smartCareReadback({ clientId, documentId: "701", diagnoses, allDates: true });
  assert.equal(stored.status, "verified");
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed, structuredClone(stored.document)]);
  assert.equal(fixture.pending.size, 0);
});

test("a corrected retry independently confirms restoration after the delete response is lost", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  const firstRetryRequest = fixture.events.length;
  fixture.afterResponse = operation => {
    if (operation === "deletedocument") throw new TypeError("Failed to fetch");
  };
  const correctedFile = diagnosisFile(corrected);

  const interrupted = await fixture.tab().smartCareFile(correctedFile);

  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.documentId, "701");
  assert.equal(fixture.storage.size, 1);
  assert.deepEqual(fixture.events.slice(firstRetryRequest).filter(operation => writeOperations.has(operation)), ["deletedocument"]);
  delete fixture.afterResponse;
  const browser = fixture.tab();
  const restored = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(restored.documents), [signed]);
  assert.equal(fixture.pending.size, 0);

  const followingRetry = fixture.events.length;
  const result = await browser.smartCareFile(correctedFile);

  assert.equal(result.status, "filed");
  assert.equal(result.documentId, "702");
  assert.equal(fixture.events.slice(followingRetry).includes("deletedocument"), false);
  const verified = await browser.smartCareReadback({ clientId, documentId: result.documentId, diagnoses: corrected, allDates: true });
  assert.equal(verified.status, "verified");
  assert.deepEqual(structuredClone(verified.document), { documentId: "702", status: "In Progress", version: "1" });
  const listed = await browser.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed, structuredClone(verified.document)]);
  assert.equal(fixture.pending.size, 0);

  const identicalStart = fixture.events.length;
  const identical = await browser.smartCareFile(correctedFile);

  assert.equal(identical.status, "already_filed");
  assert.equal(identical.documentId, result.documentId);
  assert.deepEqual(fixture.events.slice(identicalStart).filter(operation => writeOperations.has(operation)), []);
});
