const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openTab, loadPanel, loadModule, catalogApproval } = require("./helpers/smartcare-browser.cjs");

const diagnoses = [{ icd10: "A01.0", type: "Primary" }];
const input = { clientId: "4101", diagnoses };
const file = new Blob([JSON.stringify(input)]);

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
    assert.doesNotMatch(JSON.stringify(result), /4101|A01\.0|Synthetic chart/);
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
  assert.doesNotMatch(JSON.stringify(result), /some-chart|99999|unexpected/);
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
  assert.doesNotMatch(JSON.stringify(operator), /4101|A01\.0/);

  tab.ApplicationLoggedInUserID = 81;
  tab.ClientID = 4102;
  const chart = await tab.smartCarePreflight(new Blob([JSON.stringify({ ...input, clientId: "4102" })]));
  assert.equal(chart.reason, "SmartCare chart scope is unverified.");
  assert.doesNotMatch(JSON.stringify(chart), /4102|A01\.0/);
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
    assert.doesNotMatch(JSON.stringify(result), /4101|A01\.0/);
  }
  assert.deepEqual(requests, []);
});

test("a deployment policy cannot enable operations whose scope checks have yet to ship", async t => {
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
  assert.doesNotMatch(JSON.stringify(result), /outside|99999|unexpected.*session|4101|A01\.0/);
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
    assert.doesNotMatch(JSON.stringify(result), /secret-marker|outside|4101|A01\.0|B01\.0/);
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
  assert.doesNotMatch(JSON.stringify(result), /4101|A01\.0/);
  assert.equal(timing.finished, true);
  assert.deepEqual(timing.requests, []);
  assert.deepEqual(requests, []);
});
