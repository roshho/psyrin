const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const { sandboxPanelSource } = require("../scripts/smartcare-demo.cjs");

const portal = "https://dtappleseedsc.smartcarenet.com/AppleseedSmartcareTrain/";
const app = `${portal}BasePages/Application.aspx`;

test("the sandbox launcher limits panel loading to the training application", async () => {
  const source = await sandboxPanelSource();
  for (const url of [portal, app.replace("Train/", "/"), app.replace("dtappleseedsc", "other")]) {
    const window = {};
    vm.runInNewContext(source, {
      window, top: window, location: new URL(url),
      setInterval() { assert.fail(`Unexpected panel startup on ${url}`); },
    });
  }
});

test("the sandbox launcher enables the filing queue when the training chart becomes active", async t => {
  const dom = new JSDOM('<input id="BrowserWindowTimeStamp" value="test-tab">', {
    url: `${app}?scId=17`, runScripts: "outside-only",
  });
  t.after(() => dom.window.close());

  let checkForChart;
  let cleared = false;
  dom.window.setInterval = callback => { checkForChart = callback; return 1; };
  dom.window.clearInterval = () => { cleared = true; };
  dom.window.fetch = () => assert.fail("Loading the sandbox panel must send zero additional requests.");
  dom.window.launcherQueue = {
    chart() {
      if (dom.window.ClientID) return { clientId: String(dom.window.ClientID), key: "test-chart" };
    },
    async request({ action }) {
      assert.equal(action, "list");
      return { entries: [], batches: [] };
    },
  };
  vm.runInContext(await sandboxPanelSource(), dom.getInternalVMContext());

  checkForChart();
  const panelId = "psyrin-smartcare-panel";
  assert.equal(dom.window.document.getElementById(panelId), null);
  assert.equal(cleared, false);

  Object.assign(dom.window, { ClientID: 14824, CurrentClientName: "Training Client", CurrentHistoryId: 7,
    globalBannerTabIndex: 2, ApplicationLoggedInUserID: 51 });
  checkForChart();
  const { shadowRoot } = dom.window.document.getElementById(panelId);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cleared, true);
  assert.equal(shadowRoot.querySelector("#chart").textContent, "Current client 14824");
  assert.equal(shadowRoot.querySelector('input[type="file"]').disabled, false);
  assert.equal(shadowRoot.querySelector("#use-sample").textContent, "Use sample JSON");
  assert.equal(shadowRoot.querySelector("#filing-queue").hidden, false);
  assert.equal(shadowRoot.querySelector('button[type="submit"]').disabled, true);
});

test("the pinned runner checks the scratch baseline and blocks correction through ordinary queue filing", async t => {
  const source = await sandboxPanelSource();
  const documents = ["346567", "346580", "346634"].map(documentId => ({ documentId, status: "In Progress", version: "1" }));
  const diagnoses = [{ icd10: "F33.1", type: "Primary", severity: "Low" }, { icd10: "F41.1", type: "Additional" }];
  const rows = diagnoses.map(row => [row.icd10, row.type, row.severity ?? ""]);
  const savedCheckpoint = JSON.stringify({
    baseline: JSON.stringify(documents.map(row => Object.values(row))),
    inputHash: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    documentId: "346640", finished: true, validationPassed: true,
  });
  const checkpointKey = "psyrin:filing:v1:51:14815";
  const cases = [
    { name: "the saved draft is gone and the earlier scratch work remains", listed: documents, pendingId: "237", allow: true },
    { name: "a new pending edit is present", listed: documents, pendingId: "311", allow: false },
    { name: "another saved draft is missing", listed: documents.slice(1), pendingId: "237", allow: false },
    { name: "a queued original filing cannot correct an earlier filing", listed: documents, queuedCorrection: true },
  ];

  for (const { name, listed, pendingId, allow, queuedCorrection } of cases) await t.test(name, async subtest => {
    const dom = new JSDOM('<input id="BrowserWindowTimeStamp" value="test-tab">', { url: app, runScripts: "outside-only" });
    subtest.after(() => dom.window.close());
    const window = dom.window;
    let checkForChart;
    Object.assign(window, { ClientID: 14815, CurrentClientName: "Scratch Client", CurrentHistoryId: 7,
      globalBannerTabIndex: 2, ApplicationLoggedInUserID: 51, TextEncoder, AbortSignal,
      setInterval(callback) { checkForChart = callback; return 1; }, clearInterval() {},
      async fetch(url) {
        assert.equal(queuedCorrection, undefined, "The queue filing must stop before pending checks or writes.");
        assert.equal(url.searchParams.get("FunctionName"), "GetUnsavedChangesList");
        const handler = `OpenUnsavedChangesDocument(0,978,unescape('Diagnosis'),0,unescape('Scratch Client'),14815,14815,0,unescape('Diagnosis Document'),0,${pendingId},346634)`;
        const response = new Response(JSON.stringify({ UnsavedChangeId: 0, UnsavedChangeHTML: `<a onclick="${handler}">Pending</a>` }));
        Object.defineProperty(response, "url", { value: url.href });
        return response;
      },
    });
    Object.defineProperty(window.crypto, "subtle", { value: webcrypto.subtle });
    Object.defineProperty(window.navigator, "locks", { value: { request: (_key, _options, run) => run({}) } });
    vm.runInContext(source, dom.getInternalVMContext());
    checkForChart();
    window.localStorage.setItem(checkpointKey, savedCheckpoint);
    const requested = queuedCorrection ? [{ ...diagnoses[0], severity: "High" }, diagnoses[1]] : diagnoses;
    window.smartCarePrepare = async () => ({
      status: "prepared", clientId: "14815", diagnoses: requested, documents: listed, mappings: new Map(),
    });
    window.smartCareReadback = async ({ documentId }) => documentId
      ? { status: "not_in_list_response", documentId }
      : { status: "listed", documents: listed };
    // Stop just before a new filing so this test exercises only reset and checkpoint handling.
    window.smartCareInspectDrafts = async () => ({ status: "filing_blocked" });

    const input = { clientId: "14815", diagnoses: requested };
    const result = queuedCorrection
      ? await window.smartCareFile({ text: async () => JSON.stringify(input) }, { queueFiling: true })
      : await window.smartCareFileDiagnosisDraft(input);
    assert.equal(result.status, queuedCorrection ? "draft_conflict" : allow ? "filing_blocked" : "recovery_required");
    assert.equal(window.localStorage.getItem(checkpointKey), allow ? null : savedCheckpoint);
  });
});
