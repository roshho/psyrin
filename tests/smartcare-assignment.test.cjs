const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { openTab, metadata, documentGrid, editor, draftRevisionXml, parseDiagnosisRow } = require("./helpers/smartcare-browser.cjs");

const origin = "https://dtappleseedsc.smartcarenet.com";
const app = `${origin}/AppleseedSmartcareTrain/BasePages/Application.aspx`;

function assignmentTab(t, { address = app, client = "14824", operator = "761", clinic = "AppleseedSmartcareTrain",
  responses = [], respond } = {}) {
  const requests = [];
  const tab = openTab(t, {
    ClientID: client, CurrentClientName: "Training Chart", CurrentHistoryId: "1",
    globalBannerTabIndex: "2", ApplicationLoggedInUserID: operator,
    async fetch(url, options) {
      requests.push({ url, options });
      assert.equal(url.origin, origin);
      assert.ok(url.pathname.startsWith("/AppleseedSmartcareTrain/"));
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.redirect, "manual");
      assert.equal(options.referrerPolicy, "same-origin");
      const body = respond ? respond(url, options) : responses.shift();
      assert.notEqual(body, undefined, `Unexpected request to ${url.pathname}`);
      return { url: url.href, status: 200, text: async () => body };
    },
  }, { address });
  const banner = tab.document.createElement("span");
  banner.id = "ctl00_OrganisationName";
  banner.textContent = `${clinic} | 12/02/2026`;
  tab.document.body.append(banner);
  return { tab, requests };
}

for (const [name, options] of [
  ["a different host", { address: app.replace("dtappleseedsc", "unapproved") }],
  ["a different application base", { address: app.replace("AppleseedSmartcareTrain", "OtherTrain") }],
  ["a different sandbox operator", { operator: "762" }],
  ["a chart outside the assignment", { client: "9001" }],
  ["a different organization banner", { clinic: "Other training clinic" }],
]) {
  test(`the assignment runner denies ${name} before any request`, async t => {
    const { tab, requests } = assignmentTab(t, options);
    const result = await tab.smartCareReadback({ clientId: tab.ClientID, allDates: true });
    assert.equal(result.status, "scope_denied");
    assert.equal(requests.length, 0);
  });
}

test("the training Documents list accepts the native chart-scoped link and ignores secondary actions", async t => {
  const grid = `<table id="GridViewDocumentListRadGrid"><tr><td></td><td>
    <span class="GridLinks" onclick="OpenSelectedDocument('/AppleseedSmartcareTrain/',978,731,0,'N');">Diagnosis Document</span>
    <span onclick="OpenSelectedDocument('/AppleseedSmartcareTrain/','978','731','0','Y');"></span></td>
    <td></td><td>In Progress</td><td>1</td></tr></table><script>dxo.pageCount=1;dxo.pageIndex=0;</script>`;
  const { tab, requests } = assignmentTab(t, { responses: [
    metadata({ ClientId: 14824, ScreenId: 5, Action: "" }) + grid,
    metadata({ ClientId: 14824, ScreenId: 5, Action: "FilterListPageData" }) + grid,
  ] });
  const result = await tab.smartCareReadback({ clientId: "14824", allDates: true });
  assert.deepEqual(structuredClone(result), {
    status: "listed", clientId: "14824", documents: [{ documentId: "731", status: "In Progress", version: "1" }],
  });
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ url }) => url.pathname.endsWith("/List.aspx")));
});

test("the assignment runner reconciles a known autosave after manual discard and files only the corrected rows", async t => {
  const clientId = "14815";
  const doc = { documentId: "731", status: "In Progress", version: "1" };
  const mappings = { "F33.1": [69991, "16264901000119109"], "F41.1": [70013, "191708009"] };
  const initial = [{ icd10: "F33.1", type: "Primary" }, { icd10: "F41.1", type: "Additional" }];
  const corrected = initial.slice(0, 1);
  let pending;
  let saved;
  let rows = [];
  let interrupt = true;
  const { tab, requests } = assignmentTab(t, { client: clientId, respond(url, { body }) {
    const action = body.get("action");
    const parameters = body.get("requestParametersValues") ?? "";
    const page = fields => metadata({ ClientId: Number(clientId), ScreenId: 978, HistoryId: "1", Action: action,
      RequestProcessed: true, ErrorInfo: "", ErrorHTML: "", ...fields });
    if (url.pathname.endsWith("/List.aspx")) {
      return metadata({ ClientId: Number(clientId), ScreenId: 5, Action: action }) + documentGrid(saved ? [doc] : []) +
        `<script>dxo.pageCount=${saved ? 1 : 0};dxo.pageIndex=0;</script>`;
    }
    if (url.pathname.endsWith(".ashx")) {
      const code = parameters.split("SearchKeyWord=").at(-1);
      const [ICD10CodeId, SNOMEDCTCode] = mappings[code];
      return JSON.stringify([{ ICD10Code: code, ICD10CodeId, SNOMEDCTCode, SNOMEDCTCodeId: 501,
        SNOMEDCTDescription: "Synthetic mapping", DSMDescription: "Synthetic description", Billable: "Y" }]);
    }
    if (action === "new") {
      rows = [];
      return page({ ObjectDocumentInformation: { DocumentId: 0, Author: "Training Operator" }, UnsavedChangeId: 0,
        PageDataSetXml: "<DataSetDocumentMaster><Documents><AuthorId>761</AuthorId></Documents></DataSetDocumentMaster>" });
    }
    if (action === "InsertCustomGrid") {
      const { icd10, type, severity } = parseDiagnosisRow(tab, body);
      rows.push({ icd10, type, severity });
      return page({ UnsavedChangeId: 0 });
    }
    if (url.searchParams.get("FunctionName") === "Autosave") {
      pending = structuredClone(rows);
      return JSON.stringify({ UnsavedChangeId: 301, Error: "", DSXmlMergeError: "" });
    }
    if (parameters.startsWith("UnsavedChangeId=301^DocumentNavigationName=")) {
      if (interrupt) throw new Error("Simulated interruption before checking the pending item");
      return editor({ documentId: "0", status: "New", diagnoses: pending }, clientId, {
        ClientId: Number(clientId), UnsavedChangeId: 301, ScreenWithUnsavedChanges: "Y",
      });
    }
    if (action === "update") {
      saved = pending;
      pending = undefined;
      return page({ UnsavedChangeId: 0, ObjectDocumentInformation: { DocumentId: Number(doc.documentId), CurrentVersionStatusName: doc.status },
        PageDataSetXml: draftRevisionXml(doc), ValidationInfoHTML: "", WarningInfoHTML: "" });
    }
    assert.ok(saved && parameters.includes(`DocumentId=${doc.documentId}`));
    return editor({ ...doc, diagnoses: saved }, clientId, { ClientId: Number(clientId), UnsavedChangeId: 0, PageDataSetXml: draftRevisionXml(doc) });
  } });
  const count = tab.document.createElement("span");
  count.id = "UnsavedChangesCount";
  count.textContent = "0";
  tab.document.body.append(count);
  tab.navigator = { locks: { request: (_name, _options, callback) => callback({}) } };
  const file = diagnoses => new Blob([JSON.stringify({ clientId, diagnoses })]);

  const interrupted = await tab.smartCareFile(file(initial));
  assert.equal(interrupted.status, "recovery_required");
  assert.equal(pending.length, 2);
  assert.equal(saved, undefined);

  const needsReview = await tab.smartCareFile(file(corrected));
  assert.equal(needsReview.pendingReviewId, "301");
  pending = undefined;
  interrupt = false;

  const result = await tab.smartCareFile(file(corrected), { confirmedDiscardedPendingId: "301", reviewedAssignmentPending: true });
  assert.equal(result.status, "filed");
  assert.deepEqual(saved, [{ ...corrected[0], severity: "" }]);
  assert.equal(requests.filter(({ options }) => options.body.get("action") === "update").length, 1);
  assert.ok(requests.every(({ url }) => !["GetUnsavedChangesList", "DeleteUnsavedChangesById"].includes(url.searchParams.get("FunctionName"))));
});

test("the bookmarklet refuses the wrong deployment and reopens an existing panel only on the training application page", () => {
  const html = readFileSync(resolve(__dirname, "../dist/open-smartcare-panel.html"), "utf8");
  const bookmark = html.match(/href="javascript:([^"]+)"/);
  assert.ok(bookmark);
  const source = decodeURIComponent(bookmark[1]);
  let notices = 0;
  let opens = 0;
  const bundle = readFileSync(resolve(__dirname, "../dist/smartcare.js"));
  const window = { psyrinAssignmentBookmark: createHash("sha256").update(bundle).digest("hex"), smartCareOpenPanel() { opens++; } };
  window.top = window;
  for (const address of [app.replace("dtappleseedsc", "foreign"), `${origin}/AppleseedSmartcareTrain/`, app]) {
    vm.runInNewContext(source, { window, alert() { notices++; }, location: new URL(address) });
  }
  assert.equal(notices, 2);
  assert.equal(opens, 1);
});
