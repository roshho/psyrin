const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openTab, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow } =
  require("./helpers/smartcare-browser.cjs");

const clientId = "14815";
const diagnoses = [
  { icd10: "F33.1", type: "Primary", severity: "Medium" },
  { icd10: "F41.1", type: "Additional" },
  { icd10: "Z59.00", type: "Provisional" },
];
const corrected = [diagnoses[0], diagnoses[2]];
const signed = { documentId: "600", status: "Signed", version: "1" };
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

function trainingFixture(t) {
  const documents = new Map([[signed.documentId, { ...signed }]]);
  const pending = new Map();
  const storage = new Map();
  const events = [];
  let grid = [];
  let nextDocument = 701;
  let nextPending = 201;
  let timestamp = "tab-1";
  let activeTab;
  const fixture = { documents, pending, storage, events };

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
          storage.set(key, value);
          fixture.afterRecord?.(JSON.parse(value));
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
            const draft = documents.get(documentId);
            data = editor({ ...draft, diagnoses: draft.rows }, clientId);
            break;
          }
          case "GetUnsavedChangesList": {
            const listed = [...pending.values()].filter(item => item.id !== fixture.omittedPendingId);
            data = JSON.stringify({ UnsavedChangeId: 0, UnsavedChangeHTML: listed.map(item =>
              pendingEntry({ ...item, clientId: item.client })).join("") });
            break;
          }
          case "new":
            grid = [];
            data = metadata({ ClientId: clientId, ObjectDocumentInformation: { DocumentId: 0, Author: "Operator" },
              PageDataSetXml: "<DataSetDocumentMaster><Documents><AuthorId>1</AuthorId></Documents></DataSetDocumentMaster>" });
            break;
          case "InsertCustomGrid": {
            const { icd10, type, severity, order } = parseDiagnosisRow(browser, body);
            assert.equal(order, grid.length + 1);
            grid.push({ icd10, type, severity });
            data = metadata({ ErrorInfo: "" }) + `<div>${icd10}</div>`;
            break;
          }
          case "Autosave": {
            const id = String(nextPending++);
            pending.set(id, { id, client: clientId, screen: "978", documentId: "0", rows: [...grid] });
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
            const id = fixture.rejectBeforeSave ? "0" : String(nextDocument++);
            if (id !== "0") documents.set(id, { documentId: id, status: "In Progress", version: "1", rows });
            data = metadata({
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
    }, timestamp);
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

async function leaveRecordedSave(fixture) {
  fixture.afterRecord = attempt => {
    if (attempt.documentId && !attempt.finished) fixture.replaceSession();
  };
  const interrupted = await fixture.tab().smartCareFile(diagnosisFile(diagnoses));
  assert.equal(interrupted.status, "recovery_required");
  assert.equal(interrupted.documentId, "701");
  delete fixture.afterRecord;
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
  assert.match(result.reason, /sign-in or active-session warning/);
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
  assert.match(failed.reason, /scratch diagnosis failed validation/);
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
  const retry = await reopened.smartCareFile(diagnosisFile(corrected));

  assert.equal(retry.status, "recovery_required");
  assert.match(retry.reason, /autosave.*pending item ID/i);
  assert.deepEqual([...fixture.storage], [[key, recorded]]);
  assert.deepEqual([...fixture.pending.values()], pending);
  const writes = ["new", "InsertCustomGrid", "Autosave", "DeleteUnsavedChangesById", "update", "deletedocument"];
  assert.deepEqual(fixture.events.slice(eventCount).filter(operation => writes.includes(operation)), []);
  const listed = await reopened.smartCareReadback({ clientId, allDates: true });
  assert.deepEqual(structuredClone(listed.documents), [signed]);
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

test("an explicit validation rejection with no saved draft or remaining autosave confirms the starting state", async t => {
  const fixture = trainingFixture(t);
  fixture.rejectBeforeSave = true;
  fixture.validationError = "Validation rejected the new draft.";
  const browser = fixture.tab();

  const result = await browser.smartCareFile(diagnosisFile(diagnoses));

  assert.equal(result.status, "filing_failed");
  assert.match(result.reason, /Validation rejected the new draft/);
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
