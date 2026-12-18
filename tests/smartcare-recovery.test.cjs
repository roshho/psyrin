const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openTab, legacyApproval, loadPanel, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow,
  filingCheckpointKey, receiptIdentity, stageReceipt, draftRevisionXml, pendingEditor, simulatedStorage } =
  require("./helpers/smartcare-browser.cjs");

const clientId = "14815";
const diagnoses = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional" },
  { icd10: "Z59.00", type: "Provisional" },
];
const corrected = [diagnoses[0], diagnoses[2]];
const signed = { documentId: "600", status: "Signed", version: "1" };
const checkpointKey = filingCheckpointKey(legacyApproval, clientId, "1");
const legacyKey = `psyrin:filing:v1:1:${clientId}`;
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

function trainingFixture(t, { approval = legacyApproval, storage = new Map(), heldLocks = new Set() } = {}) {
  const documents = new Map([[signed.documentId, { ...signed }]]);
  const pending = new Map();
  const events = [];
  const ownership = new Map();
  let nextDocument = 701;
  let nextPending = 201;
  let timestamp = "tab-1";
  let activeTab;
  const fixture = { documents, pending, storage, events };

  function tab(operator = "1") {
    let verifiedDraft;
    let grid;
    const browser = openTab(t, {
      ClientID: clientId,
      CurrentClientName: "Scratch Client",
      CurrentHistoryId: "2",
      globalBannerTabIndex: "0",
      ApplicationLoggedInUserID: operator,
      navigator: { locks: { async request(name, _options, callback) {
        if (heldLocks.has(name)) return callback(null);
        heldLocks.add(name);
        try { return await callback({}); }
        finally { heldLocks.delete(name); }
      } } },
      localStorage: simulatedStorage(storage, {
        setItem(key, value) {
          const attempt = JSON.parse(value);
          fixture.beforeRecord?.(attempt);
          storage.set(key, value);
          fixture.afterRecord?.(attempt);
        },
      }),
      async fetch(url, { body }) {
        const action = body.get("action");
        const parameters = new URLSearchParams((body.get("requestParametersValues") ?? "").replaceAll("^", "&"));
        const documentId = parameters.get("DocumentId");
        const endpoint = url.pathname.split("/").at(-1);
        const operation = url.searchParams.get("FunctionName") ??
          (documentId === "0" ? "pending editor" : documentId ? "editor" : action || endpoint);
        events.push(operation);
        await fixture.pauseBeforeResponse?.(operation);
        const override = fixture.beforeResponse?.(operation, browser);
        if (override) return { url: url.href, ok: false, status: override, text: async () => "" };

        // The simulated server resolves history and tab identity itself at the point of use.
        const serverScope = fixture.serverScope ?? { clinic: approval.clinic, clientId, operator };
        const bound = serverScope.clinic === approval.clinic && serverScope.clientId === clientId && serverScope.operator === operator;
        if (["new", "InsertCustomGrid", "Autosave", "update"].includes(operation) && (!bound ||
            (operation === "Autosave" ? body.get("CurrentTabId") !== "0" : body.get("historyId") !== "2"))) {
          return { url: url.href, status: 409, text: async () => "" };
        }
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
          case "pending editor": {
            const item = pending.get(parameters.get("UnsavedChangeId"));
            data = pendingEditor(item.id, item.rows, approval, clientId);
            break;
          }
          case "editor": {
            const draft = documents.get(documentId);
            verifiedDraft = structuredClone({ draft, documents: [...documents.keys()] });
            data = editor({ ...draft, diagnoses: draft.rows }, clientId, {
              PageDataSetXml: draftRevisionXml(draft), ...ownership.get(documentId),
            });
            break;
          }
          case "GetUnsavedChangesList": {
            const listed = [...pending.values()].filter(item => item.id !== fixture.omittedPendingId);
            data = JSON.stringify({ UnsavedChangeId: 0, UnsavedChangeHTML: listed.map(item => {
              const entry = pendingEntry({ ...item, clientId: item.client });
              return fixture.listToken && item.token ? entry.replace(`${item.id},0)`,
                `${item.id},0,'',unescape('PsyrinFilingAttempt%3D${item.token}'))`) : entry;
            }).join("") });
            break;
          }
          case "new":
            assert.deepEqual(Object.fromEntries(body), { ajaxRequest: "true", historyId: "2", action: "new",
              requestParametersValues: "NoteType=0^DocumentNavigationId=0^DocumentNavigationName=Diagnosis Document^CDAGProgramId=0" });
            assert.ok(storage.has(filingCheckpointKey(approval, clientId, operator)));
            grid = [];
            data = stageReceipt(approval, clientId, operator, "2", operation, { ObjectDocumentInformation: { DocumentId: 0, Author: "Operator" },
              PageDataSetXml: `<DataSetDocumentMaster><Documents><AuthorId>${operator}</AuthorId></Documents></DataSetDocumentMaster>` });
            break;
          case "InsertCustomGrid": {
            const { icd10, type, severity, order } = parseDiagnosisRow(browser, body);
            assert.equal(order, grid.length + 1);
            grid.push({ icd10, type, severity });
            data = stageReceipt(approval, clientId, operator, "2", operation, {
              DocumentVersionId: "-1", ICD10Code: icd10, DiagnosisOrder: order, DiagnosisTypeText: type, SeverityText: severity,
            });
            break;
          }
          case "Autosave": {
            assert.deepEqual(JSON.parse(body.get("UnsavedChangesXML")), { DataSetDocumentMaster: {
              Documents: { AuthorId: operator }, _xmlns: "http://tempuri.org/DataSetDocumentMaster.xsd",
              "_xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
            } });
            const id = String(nextPending++);
            const token = body.get("CustomScreenFilters").split("=")[1];
            pending.set(id, { id, client: clientId, screen: "978", documentId: "0", rows: structuredClone(grid), token });
            data = JSON.stringify({ ...receiptIdentity(approval, clientId, operator, "2", "Autosave"),
              UnsavedChangeId: id, FilingAttempt: token, DocumentId: 0, Error: "", DSXmlMergeError: "" });
            break;
          }
          case "DeleteUnsavedChangesById":
            pending.delete(body.get("UnsavedChangeId"));
            data = "{}";
            break;
          case "update": {
            const pendingId = parameters.get("UnsavedChangeId");
            const item = pending.get(pendingId);
            if (item?.client !== clientId || item.documentId !== "0" || JSON.stringify(item.rows) !== JSON.stringify(grid)) {
              return { url: url.href, status: 409, text: async () => "" };
            }
            assert.deepEqual(Object.fromEntries(parameters), {
              UnsavedChangeId: pendingId, documentId: "0", DocumentNavigationId: "0", DocumentNavigationName: "Diagnosis Document",
              IsRecordExistForProxy: "0", newAuhorId: operator, newauthorname: "Operator", associatedNoteScreenId: "0",
              KeyScreenTabName: "", checkForWarnings: "1", ActionSignOrComplete: "true",
            });
            const { rows, token } = item;
            if (!fixture.keepRejectedPending) pending.delete(pendingId);
            const id = fixture.rejectBeforeSave ? "0" : String(nextDocument++);
            if (id !== "0") documents.set(id, { documentId: id, status: "In Progress", version: "1", rows });
            if (id !== "0") ownership.set(id, { FilingAttempt: token, FilingOperatorId: operator });
            data = metadata({
              ...receiptIdentity(approval, clientId, operator, "2", "update"), FilingAttempt: token, UnsavedChangeId: pendingId,
              DocumentId: id, DocumentVersion: id === "0" ? "0" : "1", RequestProcessed: true,
              PageDataSetXml: id === "0" ? undefined : draftRevisionXml(documents.get(id)),
              ObjectDocumentInformation: { DocumentId: id, CurrentVersionStatusName: id === "0" ? "New" : "In Progress" },
              ValidationInfoHTML: fixture.validationError ?? "", WarningInfoHTML: "", ErrorInfo: "", ErrorHTML: "",
            });
            break;
          }
          case "deletedocument": {
            const id = parameters.get("documentId");
            const draft = documents.get(id);
            const unchanged = !pending.size && draft?.status === "In Progress" &&
              JSON.stringify(verifiedDraft) === JSON.stringify({ draft, documents: [...documents.keys()] });
            if (unchanged) documents.delete(id);
            data = metadata({ ...receiptIdentity(approval, clientId, operator, "2", "deletedocument"),
              DocumentId: id, DocumentVersion: draft?.version, RequestProcessed: unchanged, ErrorInfo: "", ErrorHTML: "" });
            break;
          }
          default:
            assert.fail(`Unexpected SmartCare operation: ${operation}`);
        }
        data = fixture.changeResponse?.(operation, data) ?? data;
        fixture.afterResponse?.(operation, browser);
        return { url: url.href, status: 200, ok: true, text: async () => data };
      },
    }, { timestamp, approval, simulateWrites: true,
      address: `${approval.origin}${approval.applicationBase}/BasePages/Application.aspx` });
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
    fixture.storage.set(legacyKey, raw);

    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "recovery_required");
    assert.match(result.reason, /filing checkpoint/);
    assert.deepEqual([...fixture.storage], [[legacyKey, raw]]);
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

test("an unbound checkpoint for the current chart under a different operator blocks filing", async t => {
  const fixture = trainingFixture(t);
  const key = `psyrin:filing:v1:2:${clientId}`;
  const raw = JSON.stringify({ ...freshCheckpoint, pendingId: "948112" });
  fixture.storage.set(key, raw);
  const timing = [];

  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses), { onTiming: event => timing.push(event) });

  assert.equal(result.status, "recovery_required");
  assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...fixture.storage], [[key, raw]]);
  assert.doesNotMatch(JSON.stringify({ result, timing }), /948112|inputHash|baseline/);
});

test("overlapping chart and document IDs in another clinic use independent locks and checkpoints", { timeout: 5000 }, async t => {
  const heldLocks = new Set();
  const first = trainingFixture(t, { heldLocks });
  const second = trainingFixture(t, { heldLocks, storage: first.storage,
    approval: { ...legacyApproval, clinic: "Second synthetic clinic" } });
  const paused = Promise.withResolvers();
  const release = Promise.withResolvers();
  first.pauseBeforeResponse = async operation => {
    if (operation === "new") {
      paused.resolve();
      await release.promise;
    }
  };
  const running = first.tab().smartCareFile(diagnosisFile(diagnoses));
  await Promise.race([paused.promise, running.then(result => assert.fail(JSON.stringify(result)))]);

  try {
    const competing = await first.tab("2").smartCareFile(diagnosisFile(corrected));
    assert.equal(competing.status, "preflight_failed");
    assert.match(competing.reason, /Another filing is running/);
    const independent = await second.tab().smartCareFile(diagnosisFile(corrected));
    assert.equal(independent.status, "filed");
    assert.equal(independent.documentId, "701");
  } finally {
    release.resolve();
  }
  assert.equal((await running).status, "filed");
  assert.equal(first.storage.size, 2);
  const competing = await first.tab("2").smartCareFile(diagnosisFile(corrected));
  assert.equal(competing.status, "recovery_required");
  assert.equal(competing.documentId, undefined);
  assert.equal(first.documents.get("701").rows.length, 3);
  assert.equal(second.documents.get("701").rows.length, 2);
});

test("an attempt copied from another application base cannot be adopted at the current base", async t => {
  const original = trainingFixture(t);
  await leaveRecordedSave(original);
  const approval = { ...legacyApproval, applicationBase: "/AnotherSyntheticApplication" };
  const second = trainingFixture(t, { approval, storage: original.storage });
  const foreignKey = filingCheckpointKey(approval, clientId, "1");
  second.storage.set(foreignKey, original.storage.get(checkpointKey));
  const journal = [...second.storage];
  const result = await second.tab().smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /filing checkpoint/);
  assert.deepEqual(second.events, []);
  assert.deepEqual([...second.storage], journal);
  assert.doesNotMatch(JSON.stringify(result), /AnotherSyntheticApplication|701/);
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

test("legacy checkpoints cannot adopt matching saved or pending records by identifier", async t => {
  const fixture = trainingFixture(t);
  const browser = fixture.tab();
  assert.equal((await browser.smartCareFile(diagnosisFile(diagnoses))).status, "filed");
  const { inputHash } = JSON.parse(fixture.storage.get(checkpointKey));
  fixture.storage.delete(checkpointKey);

  for (const evidence of [
    { documentId: "701", validationPassed: true, finished: true },
    { pendingId: "201", restoring: true },
  ]) {
    const legacy = JSON.stringify({ ...freshCheckpoint, inputHash, ...evidence });
    fixture.storage.set(legacyKey, legacy);
    const before = fixture.events.length;
    const result = await browser.smartCareFile(diagnosisFile(diagnoses), { confirmedDiscardedPendingId: "201" });
    assert.equal(result.status, "recovery_required");
    assert.match(result.reason, /checkpoint may belong to this chart/);
    assert.doesNotMatch(JSON.stringify(result), /701|201/);
    assert.deepEqual(fixture.events.slice(before), []);
    assert.deepEqual([...fixture.storage], [[legacyKey, legacy]]);
    assert.deepEqual([...fixture.documents.keys()], ["600", "701"]);
  }
});

async function leaveRecordedSave(fixture) {
  fixture.afterRecord = attempt => {
    if (attempt.documentId && !attempt.finished) fixture.replaceSession();
  };
  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.documentId, undefined);
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).documentId, "701");
  delete fixture.afterRecord;
}

test("a final save receipt survives a context change before readback", async t => {
  const fixture = trainingFixture(t);
  fixture.afterResponse = operation => {
    if (operation === "update") fixture.replaceSession();
  };

  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.documentId, undefined);
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).documentId, "701");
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

for (const [operation, property] of [
  ["draft_new", "targetAtUse"], ["grid_delete", "targetAtUse"], ["grid_insert", "receiptBinding"],
  ["autosave", "targetAtUse"], ["unsigned_save", "targetAtUse"], ["unsigned_save", "unsignedValidation"],
  ["unsigned_save", "rejectionCleanup"],
  ["draft_delete", "targetAtUse"],
]) {
  test(`filing cannot start without ${operation} ${property} evidence`, async t => {
    const account = legacyApproval.accounts[1];
    const approval = { ...legacyApproval, accounts: { ...legacyApproval.accounts, 1: {
      ...account, operationEvidence: { ...account.operationEvidence,
        [operation]: { ...account.operationEvidence[operation], [property]: property === "rejectionCleanup" ? undefined : " " },
      },
    } } };
    const fixture = trainingFixture(t, { approval });

    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "scope_denied");
    assert.equal(result.operation, operation);
    assert.deepEqual(fixture.events, []);
    assert.equal(fixture.storage.size, 0);
  });
}

test("a server history switch during initialization leaves the browser on the same chart and stops filing", async t => {
  const fixture = trainingFixture(t);
  fixture.pauseBeforeResponse = operation => {
    if (operation === "new") fixture.serverScope = { clinic: "Other synthetic clinic", clientId, operator: "1" };
  };
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(browser.ClientID, clientId);
  assert.deepEqual(fixture.events.filter(operation => writeOperations.has(operation)), ["new"]);
  assert.equal(fixture.events.at(-1), "new");
  assert.deepEqual([...fixture.documents.values()], [signed]);
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.storage.size, 1);
});

test("a pending edit changed between the editor and the save is preserved by the server", async t => {
  const fixture = trainingFixture(t);
  fixture.pauseBeforeResponse = operation => {
    if (operation === "update") fixture.pending.get("201").rows[0].severity = "High";
  };
  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(fixture.events.at(-1), "update");
  assert.deepEqual([...fixture.documents.values()], [signed]);
  assert.equal(fixture.pending.get("201").rows[0].severity, "High");
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).awaiting, "save");
});

test("an ambiguous save error does not trigger immediate restoration even when a draft was saved", async t => {
  const fixture = trainingFixture(t);
  fixture.changeResponse = (operation, data) => operation === "update"
    ? data.replace('&quot;ErrorInfo&quot;:&quot;&quot;', '&quot;ErrorInfo&quot;:&quot;unexpected write failure&quot;') : data;
  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(fixture.events.at(-1), "update");
  assert.ok(fixture.documents.has("701"));
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).awaiting, "save");
  assert.equal(result.documentId, undefined);
  assert.doesNotMatch(JSON.stringify(result), /unexpected write failure/);
});

test("a conflicting revision in the save receipt stops before any readback or restoration", async t => {
  const fixture = trainingFixture(t);
  fixture.changeResponse = (operation, data) => operation === "update"
    ? data.replace("&lt;/RevisionNumber&gt;", "&lt;/RevisionNumber&gt;&lt;RevisionNumber&gt;99&lt;/RevisionNumber&gt;")
    : data;
  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(fixture.events.at(-1), "update");
  const checkpoint = JSON.parse(fixture.storage.get(checkpointKey));
  assert.equal(checkpoint.awaiting, "save");
  assert.equal(checkpoint.documentId, undefined);
});

test("an autosave receipt with conflicting pending IDs leaves the checkpoint awaiting autosave", async t => {
  const fixture = trainingFixture(t);
  fixture.changeResponse = (operation, data) => operation === "Autosave"
    ? JSON.stringify({ ...JSON.parse(data), ObjectDocumentInformation: { UnsavedChangeId: "999" } }) : data;
  let beforeReceipt;
  fixture.beforeResponse = operation => {
    if (operation === "Autosave") beforeReceipt = fixture.storage.get(checkpointKey);
  };

  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.operation, "autosave");
  assert.doesNotMatch(JSON.stringify(result), /999/);
  assert.equal(fixture.events.at(-1), "Autosave");
  assert.equal(JSON.parse(beforeReceipt).awaiting, "autosave");
  assert.equal(fixture.storage.get(checkpointKey), beforeReceipt);
  assert.deepEqual([...fixture.pending.keys()], ["201"]);
});

for (const operation of ["Autosave", "update"]) {
  test(`a ${operation} acknowledgement for another clinic cannot update the checkpoint`, async t => {
    const fixture = trainingFixture(t);
    const timing = [];
    fixture.changeResponse = (name, data) => {
      if (name !== operation) return data;
      if (name === "Autosave") return JSON.stringify({ ...JSON.parse(data), ClinicId: "Other synthetic clinic" });
      return data.replace('&quot;ClinicId&quot;:&quot;Synthetic clinic&quot;', '&quot;ClinicId&quot;:&quot;Other synthetic clinic&quot;');
    };

    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses), { onTiming: event => timing.push(event) });

    assert.equal(result.status, "recovery_required");
    assert.equal(result.operation, operation === "Autosave" ? "autosave" : "unsigned_save");
    assert.equal(fixture.events.at(-1), operation);
    const attempt = JSON.parse([...fixture.storage.values()][0]);
    assert.equal(attempt.awaiting, operation === "Autosave" ? "autosave" : "save");
    assert.equal(attempt.documentId, undefined);
    if (operation === "Autosave") assert.equal(attempt.pendingId, undefined);
    assert.doesNotMatch(JSON.stringify({ result, timing, attempt }), /Other synthetic clinic/);
  });
}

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
  assert.deepEqual([...fixture.storage.entries()], recorded);
  assert.equal(fixture.pending.size, 0);

  const unrelated = { id: "81", client: clientId, screen: "978", documentId: "0" };
  fixture.pending.set(unrelated.id, unrelated);

  const retry = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(retry.status, "recovery_required");
  assert.equal(retry.documentId, undefined);
  assert.match(retry.reason, /evidence linking the saved document to this filing attempt/);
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
  assert.equal(result.documentId, undefined);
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

test("recovery stops if the signed-in operator changes during Documents readback", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  const browser = fixture.tab();
  fixture.afterResponse = operation => {
    if (operation === "List.aspx") browser.ApplicationLoggedInUserID = "2";
  };
  const checkpoint = fixture.storage.get(checkpointKey);

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.operation, "documents_list");
  assert.equal(result.documentId, undefined);
  assert.equal(fixture.events.at(-1), "List.aspx");
  assert.equal(fixture.storage.get(checkpointKey), checkpoint);
  assert.deepEqual([...fixture.documents.keys()], ["600", "701"]);
});

for (const boundary of ["before the first write", "after a grid insert"]) {
  test(`an interruption ${boundary} preserves unverified staging on retry`, async t => {
    const fixture = trainingFixture(t);
    const browser = fixture.tab();
    fixture.afterRecord = () => {
      if (boundary === "before the first write") fixture.replaceSession();
    };
    fixture.afterResponse = operation => {
      if (operation === "InsertCustomGrid") browser.ClientID = "14816";
    };

    const first = await browser.smartCareFile(diagnosisFile(diagnoses));

    assert.equal(first.status, "recovery_required");
    assert.equal(fixture.events.includes("new"), boundary !== "before the first write");
    const checkpoint = fixture.storage.get(checkpointKey);
    delete fixture.afterRecord;
    delete fixture.afterResponse;
    const before = fixture.events.length;
    const retry = await fixture.tab().smartCareFile(diagnosisFile(corrected));
    assert.equal(retry.status, "recovery_required");
    assert.match(retry.reason, /staging operation has no verified outcome/);
    assert.deepEqual(fixture.events.slice(before).filter(operation => writeOperations.has(operation)), []);
    assert.equal(fixture.storage.get(checkpointKey), checkpoint);
    assert.deepEqual([...fixture.documents.values()], [signed]);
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
    assert.match(result.reason, /contents or version/);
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
      fixture.incompleteList = true;
    }
    if (change === "unrelated pending edit") {
      fixture.pending.set("81", { id: "81", client: "14816", screen: "978", documentId: "0" });
    }
    const pending = [...fixture.pending.values()];
    const browser = fixture.tab();
    const eventCount = fixture.events.length;

    const result = await browser.smartCareFile(diagnosisFile(corrected));

    assert.equal(result.status, "recovery_required");
    assert.equal(result.documentId, change === "unrelated pending edit" ? undefined : "701");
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
  assert.equal(key, checkpointKey);
  const attempt = JSON.parse(recorded);
  assert.equal(attempt.awaiting, "autosave");
  assert.equal(attempt.pendingId, undefined);
  assert.equal(attempt.documentId, undefined);
  assert.doesNotMatch(recorded, /F33\.1|F41\.1|Z59\.00|Medium|Signed|600/);
  assert.equal(fixture.events.includes("update"), false);
  const pending = structuredClone([...fixture.pending.values()]);
  assert.deepEqual(pending, [{
    id: "201", client: clientId, screen: "978", documentId: "0", token: attempt.autosaveToken,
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
  assert.equal(reopened.document.querySelector("dialog"), null);
  assert.deepEqual([...fixture.storage], [[key, recorded]]);
  assert.deepEqual([...fixture.pending.values()], pending);
  const writes = ["new", "InsertCustomGrid", "Autosave", "DeleteUnsavedChangesById", "update", "deletedocument"];
  assert.deepEqual(fixture.events.slice(eventCount).filter(operation => writes.includes(operation)), []);
  const listed = await reopened.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed]);
});

test("a lost autosave is attributed by an authoritative reference and matching editor before manual discard", async t => {
  const fixture = trainingFixture(t);
  fixture.listToken = true;
  fixture.afterResponse = operation => {
    if (operation === "Autosave") throw new TypeError("Lost response");
  };
  const first = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(first.status, "recovery_required");
  assert.equal(fixture.events.at(-1), "Autosave");
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).pendingId, undefined);
  delete fixture.afterResponse;
  const before = fixture.events.length;
  const browser = fixture.tab();
  const review = await browser.smartCareFile(diagnosisFile(corrected));
  assert.equal(review.status, "recovery_required");
  assert.equal(review.pendingReviewId, "201");
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).pendingId, "201");
  assert.ok(fixture.events.slice(before).includes("pending editor"));
  assert.deepEqual(fixture.events.slice(before).filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...fixture.pending.keys()], ["201"]);

  fixture.pending.delete("201"); // Operator reviewed and discarded the verified item.
  const result = await browser.smartCareFile(diagnosisFile(corrected), { confirmedDiscardedPendingId: review.pendingReviewId });
  assert.equal(result.status, "filed");
  assert.equal(fixture.pending.size, 0);
  assert.equal(fixture.events.includes("DeleteUnsavedChangesById"), false);
});

test("a completed filing warns about changed diagnoses and order using saved readback", async t => {
  const fixture = trainingFixture(t);
  const browser = fixture.tab();
  const filed = await browser.smartCareFile(diagnosisFile(corrected));
  assert.equal(filed.status, "filed");
  const [[key, recorded]] = fixture.storage;
  assert.equal(key, checkpointKey);
  assert.doesNotMatch(recorded, /baseline|pendingId|F33\.1|F41\.1|Z59\.00/);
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

for (const finished of [true, false]) {
  test(`a ${finished ? "completed filing" : "saved receipt"} without an exact revision is preserved for review`, async t => {
    const fixture = trainingFixture(t);
    if (finished) {
      assert.equal((await fixture.tab().smartCareFile(diagnosisFile(diagnoses))).status, "filed");
    } else {
      await leaveRecordedSave(fixture);
    }
    const checkpoint = JSON.parse(fixture.storage.get(checkpointKey));
    assert.equal(Boolean(checkpoint.finished), finished);
    assert.equal(checkpoint.validationPassed, true);
    delete checkpoint.revisionHash;
    const raw = JSON.stringify(checkpoint);
    fixture.storage.set(checkpointKey, raw);
    const requestStart = fixture.events.length;

    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "recovery_required");
    assert.match(result.reason, /valid filing checkpoint/);
    assert.equal(fixture.storage.get(checkpointKey), raw);
    assert.deepEqual(fixture.events.slice(requestStart), []);
  });
}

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
  assert.match(changes.textContent, /Verified prior rows are unavailable/);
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

test("a processed no-save rejection leaves a changed starting Documents list for review", async t => {
  const fixture = trainingFixture(t);
  fixture.rejectBeforeSave = true;
  fixture.validationError = "Validation rejected the new draft.";
  fixture.afterResponse = operation => {
    if (operation === "update") fixture.documents.get(signed.documentId).version = "2";
  };
  const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /differs from the recorded starting state/);
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).saveRejected, true);
  assert.deepEqual(fixture.events.slice(fixture.events.indexOf("update") + 1), ["List.aspx", "FilterListPageData"]);
  assert.equal(fixture.pending.size, 0);
  assert.deepEqual([...fixture.documents.values()], [{ ...signed, version: "2" }]);
});

for (const rejectBeforeSave of [true, false]) {
  test(`a processed validation rejection with a surviving pending edit stops ${rejectBeforeSave ? "without a saved draft" : "before draft rollback"}`, async t => {
    const fixture = trainingFixture(t);
    fixture.rejectBeforeSave = rejectBeforeSave;
    fixture.validationError = "Validation rejected the new draft.";
    fixture.keepRejectedPending = true;
    const result = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));

    assert.equal(result.status, "recovery_required");
    assert.equal(result.pendingReviewId, undefined);
    assert.match(result.reason, /pending work after validation rejected/);
    assert.deepEqual([...fixture.pending.keys()], ["201"]);
    assert.deepEqual([...fixture.documents.keys()], rejectBeforeSave ? ["600"] : ["600", "701"]);
    assert.ok(fixture.events.slice(fixture.events.indexOf("update") + 1).includes("GetUnsavedChangesList"));
    const raw = fixture.storage.get(checkpointKey);
    const receipt = JSON.parse(raw);
    assert.equal(receipt.pendingId, "201");
    assert.equal(receipt.documentId, rejectBeforeSave ? undefined : "701");
    assert.equal(receipt.awaiting, undefined);
    const retry = await fixture.tab().smartCareFile(diagnosisFile(corrected), { confirmedDiscardedPendingId: "201" });
    assert.equal(retry.status, "recovery_required");
    assert.equal(fixture.storage.get(checkpointKey), raw);
    assert.deepEqual(fixture.events.slice(fixture.events.indexOf("update") + 1).filter(op => writeOperations.has(op)), []);
  });
}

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
    return { url: url.href, status: 200, ok: true, text: async () => metadata({
      ...receiptIdentity(legacyApproval, clientId, "1", "2", "deletedocument"),
      DocumentId: "701", DocumentVersion: "1", RequestProcessed: true, ErrorInfo: "", ErrorHTML: "",
    }) };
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

test("a generic delete permission cannot replace server evidence at the point of restoration", async t => {
  const original = trainingFixture(t);
  await leaveRecordedSave(original);
  const account = legacyApproval.accounts[1];
  const approval = { ...legacyApproval, accounts: { ...legacyApproval.accounts, 1: {
    ...account, operationEvidence: { ...account.operationEvidence, draft_delete: "Generic delete permission" },
  } } };
  const fixture = trainingFixture(t, { approval, storage: original.storage });
  // Continue to use the original simulated server and its verified ownership records.
  const browser = fixture.tab();
  browser.fetch = original.tab().fetch;
  const journal = [...original.storage];
  const before = original.events.length;

  const result = await browser.smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.operation, "draft_delete");
  assert.deepEqual(original.events.slice(before).filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...original.documents.keys()], ["600", "701"]);
  assert.deepEqual([...original.storage], journal);
  assert.doesNotMatch(JSON.stringify(result), /14815|701/);
});

test("a scoped checkpoint cannot adopt an overlapping draft without SmartCare's ownership marker", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  fixture.changeResponse = (operation, data) => operation === "editor"
    ? data.replace(/(&quot;FilingAttempt&quot;:&quot;)[a-f0-9-]+/, (_, field) => `${field}00000000-0000-0000-0000-000000000000`)
    : data;
  const journal = [...fixture.storage];
  const before = fixture.events.length;

  const result = await fixture.tab().smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.equal(result.operation, "document_editor");
  assert.match(result.reason, /ownership/);
  assert.equal(fixture.events.at(-1), "editor");
  assert.deepEqual(fixture.events.slice(before).filter(operation => writeOperations.has(operation)), []);
  assert.deepEqual([...fixture.documents.keys()], ["600", "701"]);
  assert.deepEqual([...fixture.storage], journal);
  assert.doesNotMatch(JSON.stringify(result), /14815|701/);
});

test("the server stops restoration if the saved state changes at deletion time", async t => {
  const fixture = trainingFixture(t);
  await leaveRecordedSave(fixture);
  fixture.beforeResponse = operation => {
    if (operation === "deletedocument") fixture.documents.get("701").modified = "2026-04-01T18:16:00";
  };
  const result = await fixture.tab().smartCareFile(diagnosisFile(corrected));

  assert.equal(result.status, "recovery_required");
  assert.match(result.reason, /did not confirm the restoration request/);
  assert.equal(fixture.events.at(-1), "deletedocument");
  assert.deepEqual([...fixture.documents.keys()], ["600", "701"]);
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).restoring, true);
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
  assert.equal(JSON.parse(fixture.storage.get(checkpointKey)).documentId, "701");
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
