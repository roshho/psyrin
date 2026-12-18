const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { redactionDetails } = require("./helpers/smartcare-redaction.cjs");
const { openTab, loadPanel, loadModule, catalogApproval, legacyApproval, documentGrid, metadata, editor, pendingEntry,
  filingScope, filingCheckpointKey } =
  require("./helpers/smartcare-browser.cjs");

const diagnoses = [{ icd10: "A01.0", type: "Primary" }];
const input = { clientId: "4101", diagnoses };
const file = new Blob([JSON.stringify(input)]);

test("redaction checks still see leaked records when generated diagnostics contain the same digits", () => {
  const diagnostics = { runRef: "89010000-0000-4000-8000-000000000000", elapsedMs: 6.8901 };
  assert.doesNotMatch(redactionDetails(diagnostics), /8901/);
  assert.match(redactionDetails({ ...diagnostics, reason: "Unexpected document 8901" }), /8901/);
});

test("SmartCare response HTML is parsed in a detached document without a browsing context", t => {
  const tab = openTab(t, {});
  const fragment = tab.parseSmartCareHtml('<p id="parsed-response">Response data</p>');

  assert.equal(fragment.ownerDocument.defaultView, null);
  assert.equal(fragment.querySelector("#parsed-response").textContent, "Response data");
  assert.equal(tab.document.getElementById("parsed-response"), null);
});

test("the shipped SmartCare scripts deny a signed-in-looking tab without deployment approval", async t => {
  let requests = 0;
  const tab = openTab(t, {
    ClientID: 4101, CurrentClientName: "Synthetic chart", CurrentHistoryId: 2,
    globalBannerTabIndex: 0, ApplicationLoggedInUserID: 81,
    async fetch(url) {
      requests++;
      return { url: url.href, ok: true, status: 200, text: async () => "" };
    },
  });

  for (const result of [
    await tab.smartCarePreflight(file),
    await tab.smartCareReadback({ clientId: input.clientId }),
    await tab.smartCareFile(file),
  ]) {
    assert.equal(result.status, "scope_denied");
    assert.equal(result.reason, "SmartCare deployment scope is unverified.");
    assert.match(result.runRef, /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(redactionDetails(result), /4101|A01\.0|Synthetic chart/);
  }
  assert.equal(requests, 0);
});

const mapping = {
  ICD10Code: "A01.0", ICD10CodeId: 101, SNOMEDCTCode: "80279009", SNOMEDCTCodeId: 202,
  SNOMEDCTDescription: "Synthetic SNOMED description", DSMDescription: "Synthetic catalog description", Billable: "Y",
};
const signedIn = {
  ClientID: 4101, CurrentClientName: "Synthetic chart", CurrentHistoryId: 2,
  globalBannerTabIndex: 0, ApplicationLoggedInUserID: 81,
};

function catalogTab(t, { globals = {}, config = {}, respond = () => ({ status: 200, text: async () => JSON.stringify([mapping]) }) } = {}) {
  const requests = [];
  const tab = openTab(t, {
    ...signedIn,
    ...globals,
    async fetch(url, options) {
      requests.push({ url: url.href, options });
      return { url: url.href, ...await respond(url, options) };
    },
  }, { approval: catalogApproval, ...config });
  return { tab, requests };
}

test("preflight resolves the exact code with only the catalog capability and approved POST fields", async t => {
  const { tab, requests } = catalogTab(t);
  const selected = new Blob([JSON.stringify({
    ...input, origin: "https://lookalike.example", method: "GET", action: "update", ClientId: "9000",
  })]);
  const result = await tab.smartCarePreflight(selected);

  assert.deepEqual(structuredClone(result), {
    status: "catalog_resolved",
    mappings: [{ icd10: "A01.0", ICD10CodeId: 101, SNOMEDCTCode: "80279009", SNOMEDCTCodeId: 202 }],
  });
  assert.equal(requests.length, 1);
  const [{ url, options }] = requests;
  assert.equal(url, "https://smartcare.example/AppleseedSmartcareTrain/ICD10Diagnosis/GenericHandlers/ICDTenDiagnosisDocumentHandler.ashx");
  assert.equal(options.method, "POST");
  assert.equal(options.mode, "same-origin");
  assert.equal(options.credentials, "same-origin");
  assert.equal(options.redirect, "manual");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.deepEqual(Object.keys(options.headers), ["X-Requested-With"]);
  assert.deepEqual([...options.body], [[
    "requestParametersValues",
    "CustomAction=TypeSearchICDKeyword^DXSearchPreference1=0^DXSearchPreference2=0^DXSearchPreference3=0^SearchType=ICDCode^SearchKeyWord=A01.0",
  ]]);
});

test("a catalog response with an unexpected identifier never appears in the result", async t => {
  const { tab } = catalogTab(t, {
    respond: () => ({
      status: 200,
      text: async () => JSON.stringify([{ ...mapping, SNOMEDCTCode: "/some-chart/99999?session=unexpected" }]),
    }),
  });

  const result = await tab.smartCarePreflight(file);

  assert.equal(result.status, "preflight_failed");
  assert.doesNotMatch(redactionDetails(result), /some-chart|99999|unexpected/);
});

for (const [name, config, reason] of [
  ["a lookalike origin", { address: "https://smartcare.example.invalid/AppleseedSmartcareTrain/BasePages/Application.aspx" }, "deployment"],
  ["a different application base", { address: "https://smartcare.example/Other/AppleseedSmartcareTrain/BasePages/Application.aspx" }, "deployment"],
  ["an insecure page", { address: "http://smartcare.example/AppleseedSmartcareTrain/BasePages/Application.aspx" }, "deployment"],
  ["an expired approval", { approval: { ...catalogApproval, validUntil: "2000-01-01T00:00:00.000Z" } }, "deployment"],
  ["an unverified clinic", { approval: { ...catalogApproval, clinic: "" } }, "deployment"],
  ["a missing role binding", { approval: {
    ...catalogApproval, accounts: { 81: { ...catalogApproval.accounts[81], role: "" } },
  } }, "operator"],
  ["a missing session binding", { approval: {
    ...catalogApproval, accounts: { 81: { ...catalogApproval.accounts[81], sessionEvidence: "" } },
  } }, "operator"],
]) {
  test(`preflight dispatches zero requests for ${name}`, async t => {
    const { tab, requests } = catalogTab(t, { config });
    const result = await tab.smartCarePreflight(file);

    assert.equal(result.status, "scope_denied");
    assert.equal(result.reason, `SmartCare ${reason} scope is unverified.`);
    assert.equal(result.operation, "catalog_lookup");
    assert.equal(result.phase, "preflight");
    assert.deepEqual(requests, []);
  });
}

test("an unapproved operator and an unapproved open chart each dispatch zero requests", async t => {
  const { tab, requests } = catalogTab(t, { globals: { ApplicationLoggedInUserID: 82 } });
  const operator = await tab.smartCarePreflight(file);
  assert.equal(operator.reason, "SmartCare operator scope is unverified.");
  assert.doesNotMatch(redactionDetails(operator), /4101|A01\.0/);

  tab.ApplicationLoggedInUserID = 81;
  tab.ClientID = 4102;
  const chart = await tab.smartCarePreflight(new Blob([JSON.stringify({ ...input, clientId: "4102" })]));
  assert.equal(chart.reason, "SmartCare chart scope is unverified.");
  assert.doesNotMatch(redactionDetails(chart), /4102|A01\.0/);
  assert.deepEqual(requests, []);
});

test("an operator change while selecting the diagnosis file stops before dispatch", async t => {
  const { tab, requests } = catalogTab(t);
  const result = await tab.smartCarePreflight({
    async text() {
      tab.ApplicationLoggedInUserID = 82;
      return file.text();
    },
  });
  assert.equal(result.status, "session_unavailable");
  assert.equal(result.operation, "catalog_lookup");
  assert.deepEqual(requests, []);
});

test("catalog-only approval blocks standalone readback and console filing", async t => {
  const { tab, requests } = catalogTab(t);
  const readback = await tab.smartCareReadback({ clientId: input.clientId });
  const filing = await tab.smartCareFile(file);

  for (const result of [readback, filing]) {
    assert.equal(result.status, "scope_denied");
    assert.equal(result.operation, "documents_list");
    assert.doesNotMatch(redactionDetails(result), /4101|A01\.0/);
  }
  assert.deepEqual(requests, []);
});

test("ordinary operation approval cannot substitute for Documents server scope evidence", async t => {
  const account = catalogApproval.accounts[81];
  const approval = { ...catalogApproval, accounts: { 81: {
    ...account, operationEvidence: { ...account.operationEvidence, documents_list: "Simulated operation evidence" },
  } } };
  const { tab, requests } = catalogTab(t, { config: { approval } });

  const result = await tab.smartCareReadback({ clientId: input.clientId });
  assert.equal(result.status, "scope_denied");
  assert.equal(result.operation, "documents_list");
  assert.deepEqual(requests, []);
});

const savedDraft = {
  documentId: "731", status: "In Progress", version: "2",
  diagnoses: [{ ...diagnoses[0], severity: "" }, { icd10: "B01.0", type: "Additional", severity: "Low" }],
};
const earlierDocument = { documentId: "732", name: "Progress Note", status: "Signed", version: "1" };
const otherClinic = "Other synthetic clinic";
const otherDraft = { ...savedDraft, diagnoses: [{ icd10: "Z99.8", type: "Primary", severity: "High" }] };
const documentsScope = { serverScope: "Synthetic server restricts this operation to the enrolled chart.", clinicIdentity: "metadata" };
const documentsApproval = {
  ...catalogApproval,
  accounts: { 81: { ...catalogApproval.accounts[81], operationEvidence: {
    ...catalogApproval.accounts[81].operationEvidence,
    documents_list: documentsScope, documents_page: documentsScope,
    document_editor: { ...documentsScope, revisionDataset: "optional" },
  } } },
};

function documentsTab(t, { approval = documentsApproval, change = (_operation, html) => html,
  changeDataset = xml => xml } = {}) {
  const operations = [];
  const { tab, requests } = catalogTab(t, { config: { approval }, respond(url, options) {
    const parameters = options.body.get("requestParametersValues");
    const scope = { ClinicId: documentsApproval.clinic, ClientId: input.clientId };
    let operation;
    let html;
    if (url.pathname.endsWith("List.aspx") && options.body.get("action") === "") {
      operation = "open";
      html = metadata(scope) + documentGrid([earlierDocument]);
    } else if (url.pathname.endsWith("List.aspx") && options.body.get("action") === "FilterListPageData") {
      const page = parameters.match(/#currentPage=(\d+)#/)?.[1];
      operation = `page ${page}`;
      html = metadata(scope) + documentGrid([page === "0" ? earlierDocument : savedDraft]) +
        `<script>dxo.pageCount=2;dxo.pageIndex=${page};</script>`;
    } else if (url.pathname.endsWith("Documents.aspx") && options.body.get("action") === "") {
      operation = "editor";
      const dataset = `<DataSetDocumentMaster>
        <Documents><DocumentId>731</DocumentId><ModifiedDate>2026-04-01T18:15:00</ModifiedDate></Documents>
        <DocumentVersions><DocumentId>731</DocumentId><DocumentVersionId>290</DocumentVersionId><RevisionNumber>2</RevisionNumber>
          <ModifiedDate>2026-04-01T18:15:00</ModifiedDate></DocumentVersions>
      </DataSetDocumentMaster>`;
      html = editor(savedDraft, input.clientId, { ...scope, PageDataSetXml: changeDataset(dataset) });
    } else if (url.pathname.endsWith("ICDTenDiagnosisDocumentHandler.ashx")) {
      operation = "catalog";
      html = JSON.stringify([mapping]);
    } else {
      operation = "unexpected request";
    }
    operations.push(operation);
    return { status: 200, text: async () => change(operation, html, scope) };
  } });
  return { tab, requests, operations };
}

function pendingTab(t, { listEvidence, listResponse, beforeResponse, checkpoint, editorResponse, simulateWrites = true }) {
  const operations = [];
  const pendingRequests = [];
  const account = documentsApproval.accounts[81];
  const editorEvidence = { serverScope: "Synthetic server validates the chart and listed pending item.", clinicIdentity: "metadata" };
  const approval = { ...documentsApproval, accounts: { 81: { ...account, clientIds: ["4101", "4102"], operationEvidence: {
    ...legacyApproval.accounts[1].operationEvidence, ...account.operationEvidence,
    document_editor: { ...account.operationEvidence.document_editor, filingOwnership: "Synthetic ownership evidence." },
    pending_editor: editorEvidence, pending_list: listEvidence,
  } } } };
  const tab = openTab(t, {
    ...signedIn,
    navigator: { locks: { request: async (_name, _options, callback) => callback({}) } },
    async fetch(url, options) {
      const endpoint = url.pathname.split("/").at(-1);
      const action = options.body.get("action");
      const scope = { ClinicId: approval.clinic, ClientId: input.clientId };
      let body;
      if (endpoint === "List.aspx") {
        operations.push(action ? "page" : "open");
        body = metadata(scope) + documentGrid([]) + "<script>dxo.pageCount=0; dxo.pageIndex=0;</script>";
      } else if (endpoint === "ICDTenDiagnosisDocumentHandler.ashx") {
        operations.push("catalog");
        body = JSON.stringify([mapping]);
      } else if (url.searchParams.get("FunctionName") === "GetUnsavedChangesList") {
        operations.push("pending");
        pendingRequests.push({ url: url.href, options });
        body = JSON.stringify({ ...scope, ...listResponse });
      } else if (endpoint === "Documents.aspx" && action === "") {
        operations.push("pending editor");
        pendingRequests.push({ url: url.href, options });
        body = editorResponse;
      } else {
        operations.push(`write ${action || url.searchParams.get("FunctionName")}`);
        body = "";
      }
      return { url: url.href, status: 200, async text() {
        beforeResponse?.(operations.at(-1), tab);
        return body;
      } };
    },
  }, { approval, simulateWrites });
  const key = filingCheckpointKey(approval, "4101", "81");
  if (checkpoint) tab.localStorage.setItem(key, checkpoint);
  return { tab, operations, pendingRequests, checkpoint: () => tab.localStorage.getItem(key) };
}

const pendingListEvidence = {
  serverScope: "Synthetic server constrains this operation to the account's fixed chart at access time.",
  clientId: "4101", clinicIdentity: "metadata",
};
const localPending = { id: "87211", clientId: "4101", documentId: "0" };
const readThroughPending = ["open", "page", "catalog", "open", "page", "pending"];
const recoveryReads = ["open", "page", "pending"];
const recoveryToken = randomUUID();
const pendingCheckpoint = JSON.stringify({ scope: filingScope(documentsApproval, "4101", "81"),
  baseline: createHash("sha256").update("[]").digest("hex"), inputHash: "a".repeat(64), pendingId: localPending.id,
  autosaveToken: recoveryToken });
const ownedPending = pendingEntry({ ...localPending, token: recoveryToken });

for (const [name, listEvidence] of [
  ["missing approval", undefined],
  ["ordinary permission", "Simulated general pending work permission"],
  ["missing server evidence", { ...pendingListEvidence, serverScope: " " }],
  ["approval for a different chart", { ...pendingListEvidence, clientId: "4102" }],
]) {
  test(`${name} for the chartless Unsaved Changes list blocks filing and recovery before dispatch`, async t => {
    for (const retained of [undefined, pendingCheckpoint]) {
      const { tab, operations, checkpoint } = pendingTab(t, { listEvidence, checkpoint: retained });
      const result = await tab.smartCareFile(file);

      assert.equal(result.status, retained ? "recovery_required" : "scope_denied");
      assert.equal(result.operation, "pending_list");
      assert.deepEqual(operations, []);
      assert.equal(checkpoint(), retained ?? null);
    }
  });
}

test("approving Unsaved Changes reads in the shipped request boundary leaves write operations disabled", async t => {
  const { tab, operations } = pendingTab(t, { listEvidence: pendingListEvidence, simulateWrites: false });
  const result = await tab.smartCareFile(file);

  assert.equal(result.status, "scope_denied");
  assert.equal(result.operation, "draft_new");
  assert.deepEqual(operations, []);
});

for (const [name, html, reason] of [
  ["empty", "", /recorded autosave is missing/],
  ["populated", pendingEntry(localPending), /contents or version could not be confirmed/],
]) {
  test(`recovery reads an ${name} approved Unsaved Changes list after verifying Documents`, async t => {
    const retained = pendingCheckpoint;
    const { tab, operations, pendingRequests, checkpoint } = pendingTab(t, {
      listEvidence: pendingListEvidence, checkpoint: retained,
      listResponse: { UnsavedChangeId: html ? Number(localPending.id) : 0, UnsavedChangeHTML: html },
    });
    const result = await tab.smartCareFile(file);

    assert.equal(result.status, "recovery_required");
    assert.equal(result.pendingReviewId, localPending.id);
    assert.match(result.reason, reason);
    assert.deepEqual(operations, recoveryReads);
    assert.equal(checkpoint(), retained);
    const [{ url, options }] = pendingRequests;
    assert.equal(url, `${tab.location.origin}/AppleseedSmartcareTrain/AjaxUnSavedChanges.aspx?FunctionName=GetUnsavedChangesList`);
    assert.equal(options.method, "POST");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "manual");
    assert.deepEqual([...options.body], []);
  });
}

for (const [name, overrides] of [
  ["a different clinic with overlapping IDs", { ClinicId: "Other clinic" }],
  ["missing required clinic metadata", { ClinicId: undefined }],
  ["a wrong-chart list envelope", { ClientId: "8901" }],
  ["a mixed-chart list", {
    UnsavedChangeHTML: pendingEntry(localPending) + pendingEntry({ id: "87212", clientId: "8901", documentId: "87213" }),
  }],
  ["a conflicting selected chart", { UnsavedChangeHTML: pendingEntry(localPending).replace("4101,4101", "4101,8901") }],
  ["a repeated pending ID", { UnsavedChangeHTML: pendingEntry(localPending).repeat(2) }],
  ["a conflicting envelope pending ID", { UnsavedChangeId: "87212" }],
  ["conflicting document references", {
    UnsavedChangeHTML: pendingEntry({ ...localPending, linkedDocumentId: "87212", documentId: "87213" }),
  }],
]) {
  test(`recovery stops at Unsaved Changes for ${name}`, async t => {
    const { tab, operations, checkpoint } = pendingTab(t, {
      listEvidence: pendingListEvidence, checkpoint: pendingCheckpoint,
      listResponse: { UnsavedChangeId: 0, UnsavedChangeHTML: ownedPending, ...overrides },
    });
    const timing = [];
    const result = await tab.smartCareFile(file, { onTiming: event => timing.push(event) });

    assert.equal(result.status, "recovery_required");
    assert.equal(result.operation, "pending_list");
    assert.match(result.reason, /authorized response scope/);
    assert.deepEqual(operations, recoveryReads);
    assert.equal(checkpoint(), pendingCheckpoint);
    assert.doesNotMatch(redactionDetails({ result, timing }), /87211|87212|87213|8901|Training draft|Other clinic/);
  });
}

for (const [name, status, switchContext] of [
  ["chart", "wrong_client", tab => { tab.ClientID = 4102; }],
  ["browser session", "session_unavailable", tab => { tab.ApplicationLoggedInUserID = 82; }],
]) {
  test(`a ${name} switch while receiving the approved Unsaved Changes response stops filing`, async t => {
    const timing = [];
    const { tab, operations, checkpoint } = pendingTab(t, {
      listEvidence: pendingListEvidence,
      listResponse: { UnsavedChangeId: 0, UnsavedChangeHTML: pendingEntry(localPending) },
      beforeResponse(operation, tab) { if (operation === "pending") switchContext(tab); },
    });
    const result = await tab.smartCareFile(file, { onTiming: event => timing.push(event) });

    assert.equal(result.status, status);
    assert.equal(result.operation, "pending_list");
    assert.deepEqual(operations, readThroughPending);
    assert.equal(checkpoint(), null);
    assert.doesNotMatch(redactionDetails({ result, timing }), /87211|Training draft/);
  });
}

for (const [name, overrides, denial] of [
  ["an overlapping ID from a different clinic", { ClinicId: "Other clinic" }, true],
  ["a wrong pending ID", { UnsavedChangeId: "87212" }, true],
  ["a conflicting document in the editor dataset", {
    PageDataSetXml: "<DataSetDocumentMaster><Documents><DocumentId>87213</DocumentId></Documents></DataSetDocumentMaster>",
  }, true],
  ["verified scope and changed rows", {}, false],
]) {
  test(`recovery preserves the checkpoint and stops at the pending editor with ${name}`, async t => {
    const timing = [];
    const { tab, operations, pendingRequests, checkpoint } = pendingTab(t, {
      listEvidence: { ...pendingListEvidence, filingReference: "Synthetic immutable reference" }, checkpoint: pendingCheckpoint,
      listResponse: { UnsavedChangeId: localPending.id, UnsavedChangeHTML: ownedPending },
      editorResponse: editor({ documentId: "0", status: "New", diagnoses: [{ icd10: "Y93.9", type: "Synthetic diagnosis" }] },
        "4101", { ClinicId: documentsApproval.clinic, ClientId: "4101", UnsavedChangeId: localPending.id,
          ScreenWithUnsavedChanges: "Y", ...overrides }),
    });

    const result = await tab.smartCareFile(file, { onTiming: event => timing.push(event) });

    assert.equal(result.status, "recovery_required");
    if (denial) assert.equal(result.operation, "pending_editor");
    else assert.match(result.reason, /ordered diagnosis rows differ/);
    assert.deepEqual(operations, [...recoveryReads, "pending editor"]);
    assert.equal(checkpoint(), pendingCheckpoint);
    const [, request] = pendingRequests;
    assert.equal(request.url, `${tab.location.origin}/AppleseedSmartcareTrain/BasePages/Documents.aspx?scId=978&isExternalURL=false`);
    assert.equal(request.options.body.get("requestParametersValues"),
      "UnsavedChangeId=87211^DocumentNavigationName=Diagnosis Document^DocumentId=0^MoreDetail=N^clientId=4101^clientName=Synthetic chart");
    assert.doesNotMatch(redactionDetails({ result, timing }), /Other clinic|Y93\.9|Synthetic diagnosis|87211|87212|87213/);
  });
}

test("a read-authorized operator verifies ordered rows on a later Documents page without writes", async t => {
  const { tab, requests, operations } = documentsTab(t);
  const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "731" });

  assert.deepEqual(structuredClone(result), {
    status: "read", clientId: "4101", document: { documentId: "731", status: "In Progress", version: "2" },
    documents: [{ documentId: "731", status: "In Progress", version: "2" }], diagnoses: savedDraft.diagnoses,
    revision: '["290","2","2026-04-01T18:15:00","2026-04-01T18:15:00"]',
  });
  assert.deepEqual(operations, ["open", "page 0", "page 1", "editor", "open", "page 0", "page 1"]);
  const [list, page, , record] = requests.map(request => request.options.body);
  assert.equal(list.get("requestParametersValues"), "DocumentNavigationName=Documents^clientId=4101^clientName=Synthetic chart");
  assert.match(page.get("requestParametersValues"), /#DateFilter=112#.*#FromDate=#ToDate=#.*#currentPage=0#/);
  assert.equal(record.get("requestParametersValues"), "DocumentId=731^MoreDetail=N^clientId=4101^clientName=Synthetic chart");
  assert.equal(tab.localStorage.length, 0);
});

for (const [label, changeDataset] of [
  ["a different revision number", xml => xml.replace("<RevisionNumber>2", "<RevisionNumber>9")],
  ["a repeated revision number", xml => xml.replace("</RevisionNumber>", "</RevisionNumber><RevisionNumber>2</RevisionNumber>")],
  ["an incomplete dataset", () => "<DataSetDocumentMaster/>"],
  ["a malformed XML dataset", () => "<DataSetDocumentMaster>"],
  ["an empty dataset field", () => ""],
]) {
  test(`readback cannot verify rows when the saved editor supplies ${label}`, async t => {
    const { tab, operations } = documentsTab(t, { changeDataset });
    const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "731", diagnoses: savedDraft.diagnoses });

    assert.equal(result.status, "readback_failed");
    assert.equal(result.diagnoses, undefined);
    assert.deepEqual(operations, ["open", "page 0", "page 1", "editor"]);
  });
}

for (const revisionDataset of ["optional", "required"]) {
  test(`readback respects the ${revisionDataset} saved editor dataset contract`, async t => {
    const account = documentsApproval.accounts[81];
    const approval = { ...documentsApproval, accounts: { 81: { ...account, operationEvidence: {
      ...account.operationEvidence, document_editor: { ...account.operationEvidence.document_editor, revisionDataset },
    } } } };
    const { tab } = documentsTab(t, { approval, changeDataset: () => undefined });
    const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "731", diagnoses: savedDraft.diagnoses });

    assert.equal(result.status, revisionDataset === "optional" ? "verified" : "readback_failed");
  });
}

for (const [name, operation, expectedOperation, expectedRequests, foreign] of [
  ["a wrong-chart initial list", "open", "documents_list", ["open"],
    scope => metadata({ ...scope, ClientId: "8901" }) + documentGrid([otherDraft])],
  ["a Documents response identifying a different screen", "open", "documents_list", ["open"],
    scope => metadata({ ...scope, ScreenId: 978 }) + documentGrid([otherDraft])],
  ["a later page from the other clinic with an overlapping client and document ID", "page 1", "documents_page",
    ["open", "page 0", "page 1"], scope => metadata({ ...scope, ClinicId: otherClinic }) + documentGrid([otherDraft]) +
      "<script>dxo.pageCount=2;dxo.pageIndex=1;</script>"],
  ["a later page with no expected clinic evidence", "page 1", "documents_page", ["open", "page 0", "page 1"],
    scope => metadata({ ClientId: scope.ClientId }) + documentGrid([otherDraft]) +
      "<script>dxo.pageCount=2;dxo.pageIndex=1;</script>"],
  ["the other clinic's editor with overlapping client and document IDs", "editor", "document_editor",
    ["open", "page 0", "page 1", "editor"], scope => editor(otherDraft, scope.ClientId, { ...scope, ClinicId: otherClinic })],
  ["an editor with no expected clinic evidence", "editor", "document_editor", ["open", "page 0", "page 1", "editor"],
    scope => editor(otherDraft, scope.ClientId)],
  ["an editor with a different document in its serialized data", "editor", "document_editor",
    ["open", "page 0", "page 1", "editor"], scope => editor(otherDraft, scope.ClientId, scope)
      .replace(String.raw`\u003cDocumentId\u003e731`, String.raw`\u003cDocumentId\u003e8999`)],
  ["an editor whose dataset contradicts the document and clinic metadata", "editor", "document_editor",
    ["open", "page 0", "page 1", "editor"], scope => editor(otherDraft, scope.ClientId, { ...scope,
      PageDataSetXml: `<DataSetDocumentMaster><Documents><DocumentId>8999</DocumentId><ClinicId>${otherClinic}</ClinicId>
        </Documents></DataSetDocumentMaster>`,
    })],
]) {
  test(`readback stops on ${name} and returns only redacted diagnostics`, async t => {
    const { tab, operations } = documentsTab(t, {
      change: (actual, html, scope) => actual === operation ? foreign(scope) : html,
    });
    const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "731" });

    assert.equal(result.status, "scope_denied");
    assert.equal(result.operation, expectedOperation);
    assert.equal(result.phase, "verify");
    assert.match(result.runRef, /^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.keys(result).sort(), ["operation", "phase", "reason", "runRef", "status"]);
    assert.equal(result.reason, "SmartCare did not confirm the authorized response scope.");
    assert.deepEqual(operations, expectedRequests);
    assert.equal(tab.localStorage.length, 0);
  });
}

for (const [name, pagination] of [
  ["a count beyond the request limit", "dxo.pageCount=101;dxo.pageIndex=0;"],
  ["more than one page count", "dxo.pageCount=2;dxo.pageIndex=0;dxo.pageCount=3;"],
]) {
  test(`readback refuses to continue pagination on ${name}`, async t => {
    const { tab, operations } = documentsTab(t, {
      change: (operation, html) => operation === "page 0" ? html.replace(/<script>.*?<\/script>/, `<script>${pagination}</script>`) : html,
    });
    const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true });

    assert.equal(result.status, "readback_failed");
    assert.match(result.reason, /Documents pagination/);
    assert.deepEqual(operations, ["open", "page 0"]);
  });
}

test("a caller-supplied document ID cannot send an editor request without a matching list record", async t => {
  const { tab, operations } = documentsTab(t);
  const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "8999" });

  assert.equal(result.status, "not_in_list_response");
  assert.deepEqual(operations, ["open", "page 0", "page 1"]);
});

test("readback withholds editor rows when the fresh listing cannot corroborate the version", async t => {
  let editorRead = false;
  const { tab, operations } = documentsTab(t, { change(operation, html, scope) {
    if (operation === "editor") editorRead = true;
    return editorRead && operation === "page 1" ? metadata(scope) + documentGrid([{ ...savedDraft, version: "3" }]) +
      "<script>dxo.pageCount=2;dxo.pageIndex=1;</script>" : html;
  } });
  const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "731" });

  assert.equal(result.status, "readback_failed");
  assert.match(result.reason, /status or version changed/);
  assert.equal(result.diagnoses, undefined);
  assert.deepEqual(operations, ["open", "page 0", "page 1", "editor", "open", "page 0", "page 1"]);
});

test("readback cannot report an empty draft from an editor response with no diagnosis grid", async t => {
  const { tab, operations } = documentsTab(t, {
    change: (operation, html) => operation === "editor" ? html.replace(/<table[\s\S]*<\/table>/, "") : html,
  });
  const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true, documentId: "731" });

  assert.equal(result.status, "readback_failed");
  assert.match(result.reason, /diagnosis grid/);
  assert.deepEqual(operations, ["open", "page 0", "page 1", "editor"]);
});

test("readback stops when the chart history changes while reading a Documents page", async t => {
  const { tab, operations } = documentsTab(t, { change(operation, html) {
    if (operation === "page 0") tab.document.getElementById("ctl00_hiddenFieldHistoryXML").value = "<DifferentHistory/>";
    return html;
  } });
  const result = await tab.smartCareReadback({ clientId: input.clientId, allDates: true });

  assert.equal(result.status, "session_unavailable");
  assert.equal(result.operation, "documents_page");
  assert.deepEqual(operations, ["open", "page 0"]);
});

test("filing checks a wrong-chart Documents response before looking up the diagnosis code", async t => {
  const { tab, operations, checkpoint } = pendingTab(t, { listEvidence: pendingListEvidence });
  const fetch = tab.fetch;
  tab.fetch = async (url, options) => {
    const response = await fetch(url, options);
    if (url.pathname.endsWith("List.aspx")) {
      return { ...response, text: async () => metadata({ ClientId: "4102", ClinicId: documentsApproval.clinic }) + documentGrid([]) };
    }
    if (url.pathname.endsWith("ICDTenDiagnosisDocumentHandler.ashx")) {
      return { ...response, text: async () => "[]" };
    }
    return response;
  };

  const invalidCode = new Blob([JSON.stringify({ ...input, diagnoses: [{ icd10: "F99.99", type: "Primary" }] })]);
  const result = await tab.smartCareFile(invalidCode);

  assert.equal(result.status, "scope_denied");
  assert.equal(result.operation, "documents_list");
  assert.deepEqual(operations, ["open"]);
  assert.equal(checkpoint(), null);
});

test("standalone preflight and read-only filing stop without writes or checkpoint changes", async t => {
  const { tab, operations } = documentsTab(t);
  const preflight = await tab.smartCarePreflight(file);
  assert.equal(preflight.status, "draft_conflict");
  assert.equal(preflight.reason, "The saved draft differs from the requested diagnoses.");
  assert.deepEqual(operations, ["open", "page 0", "page 1", "catalog", "open", "page 0", "page 1", "editor", "open", "page 0", "page 1"]);

  const filing = await tab.smartCareFile(file);
  assert.equal(filing.status, "scope_denied");
  assert.equal(filing.operation, "pending_editor");
  assert.equal(operations.length, 11);
  assert.equal(tab.localStorage.length, 0);
  const panel = loadPanel(tab);
  assert.equal(panel.querySelector("#chart-reviewed").disabled, true);
  assert.equal(panel.querySelector('button[type="submit"]').disabled, true);
  assert.equal(operations.length, 11);
});

test("a diagnosis string cannot add action or catalog parameters", async t => {
  const { tab, requests } = catalogTab(t);
  const injected = { ...input, diagnoses: [{ icd10: "A01.0^CustomAction=update", type: "Primary" }] };

  assert.equal((await tab.smartCarePreflight(new Blob([JSON.stringify(injected)]))).status, "invalid_input");
  assert.deepEqual(requests, []);
});

test("a redirect cannot forward a catalog POST or browser credentials", async t => {
  const destination = "https://outside.example/Redirect/99999?session=unexpected";
  const receivedAtDestination = [];
  const { tab, requests } = catalogTab(t, {
    respond(_url, options) {
      if (options.redirect === "manual") {
        return { type: "opaqueredirect", url: "", status: 0, text: () => assert.fail("Redirect body was read.") };
      }
      // Simulate a 307 that would otherwise forward the POST.
      receivedAtDestination.push({ destination, credentials: options.credentials, body: options.body });
      return { status: 200, redirected: true, url: destination, text: async () => "" };
    },
  });
  const result = await tab.smartCarePreflight(file);

  assert.equal(result.status, "session_unavailable");
  assert.equal(result.operation, "catalog_lookup");
  assert.equal(requests.length, 1);
  assert.deepEqual(receivedAtDestination, []);
  assert.doesNotMatch(redactionDetails(result), /outside|99999|unexpected.*session|4101|A01\.0/);
});

for (const [name, response] of [
  ["401", { status: 401, text: () => assert.fail("Authorization response body was read.") }],
  ["403", { status: 403, text: () => assert.fail("Authorization response body was read.") }],
  ["a sign-in prompt", { status: 200, text: async () => '<input type="password" value="secret-marker">' }],
  ["a changed response URL", {
    status: 200, url: "https://outside.example/?identifier=secret-marker",
    text: () => assert.fail("Unapproved response body was read."),
  }],
]) {
  test(`preflight stops the whole run on ${name}`, async t => {
    const { tab, requests } = catalogTab(t, { respond: () => response });
    const twoCodes = { ...input, diagnoses: [...diagnoses, { icd10: "B01.0", type: "Additional" }] };
    const result = await tab.smartCarePreflight(new Blob([JSON.stringify(twoCodes)]));

    assert.equal(result.status, "session_unavailable");
    assert.equal(result.operation, "catalog_lookup");
    assert.equal(requests.length, 1);
    assert.doesNotMatch(redactionDetails(result), /secret-marker|outside|4101|A01\.0|B01\.0/);
  });
}

test("the panel hides the chart and disables filing on a lookalike deployment", t => {
  const { tab, requests } = catalogTab(t, {
    config: { address: "https://not-smartcare.example/AppleseedSmartcareTrain/BasePages/Application.aspx" },
  });
  const panel = loadPanel(tab);

  assert.equal(panel.querySelector("#chart").textContent, "SmartCare deployment scope is unverified.");
  assert.equal(panel.querySelector('button[type="submit"]').disabled, true);
  assert.doesNotMatch(panel.textContent, /4101|Synthetic chart/);
  assert.deepEqual(requests, []);
});

test("the shipped browser module returns a redacted denial and zero HTTP timings", async t => {
  const { tab, requests } = catalogTab(t);
  const keys = [
    "location", "document", "DOMParser", "fetch", ...Object.keys(signedIn),
    "smartCareReadback", "smartCarePrepare", "smartCarePreflight", "smartCareInspectDrafts",
    "smartCareFile", "smartCareFileDiagnosisDraft",
  ];
  for (const key of keys) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else delete globalThis[key];
    });
    if (!key.startsWith("smartCare")) {
      Object.defineProperty(globalThis, key, { configurable: true, get: () => tab[key] });
    }
  }
  const { fileDiagnosisDraft } = await loadModule(t);
  let timing;
  const result = await fileDiagnosisDraft(input, { onTiming: value => { timing = value; } });

  assert.equal(result.status, "scope_denied");
  assert.equal(result.reason, "SmartCare deployment scope is unverified.");
  assert.equal(result.phase, "preflight");
  assert.match(result.runRef, /^[0-9a-f-]{36}$/);
  assert.doesNotMatch(redactionDetails(result), /4101|A01\.0/);
  assert.equal(timing.finished, true);
  assert.deepEqual(timing.requests, []);
  assert.deepEqual(requests, []);
});
