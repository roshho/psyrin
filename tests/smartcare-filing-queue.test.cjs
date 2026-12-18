const assert = require("node:assert/strict");
const { mkdir, mkdtemp, rename, rm, rmdir, stat, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const test = require("node:test");
const { startDemo } = require("../scripts/smartcare-demo.cjs");
const { clientId, diagnoses, documentId, pendingId, simulateSmartCare } = require("./helpers/smartcare-filing.cjs");

const panel = 'document.getElementById("psyrin-smartcare-panel")?.shadowRoot';
const examples = join(__dirname, "../examples/smartcare");

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "psyrin-queue-test-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return directory;
}

async function evaluate(demo, expression) {
  const { result, exceptionDetails } = await demo.tab("Runtime.evaluate", { expression, returnByValue: true });
  assert.ifError(exceptionDetails && new Error(exceptionDetails.exception?.description || exceptionDetails.text));
  return result.value;
}

async function waitFor(demo, expression) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = await evaluate(demo, expression);
    if (value) return value;
    await delay(30);
  }
  const details = await evaluate(demo, `({ client: globalThis.ClientID, operator: globalThis.ApplicationLoggedInUserID,
    chart: ${panel}?.querySelector("#chart").textContent, queue: ${panel}?.querySelector("#queue-entry").textContent,
    message: ${panel}?.querySelector("#queue-message").textContent, disabled: ${panel}?.querySelector('input[type="file"]').disabled })`);
  assert.fail(`Chrome did not reach the expected panel state: ${expression}\n${JSON.stringify(details)}`);
}

async function openDemo(t, options) {
  const profile = options?.profile ?? await mkdtemp(join(tmpdir(), "psyrin-queue-test-"));
  const fixtureOptions = { legacyAmendments: true, ...options?.fixtureOptions };
  const demo = await startDemo({ headless: true, ...options, fixtureOptions, profile });
  t.after(async () => {
    await demo.close();
    await demo.done;
    if (!options?.profile) await rm(profile, { recursive: true, force: true });
  });
  await waitFor(demo, `Boolean(${panel})`);
  await waitFor(demo, `!${panel}.querySelector('input[type="file"]').disabled`);
  return demo;
}

async function queueSample(demo) {
  await evaluate(demo, 'document.getElementById("use-sample").click()');
  await waitFor(demo, `${panel}.querySelector("#queue-status")?.textContent === "Queued"`);
}

async function reviewAndFile(demo) {
  await evaluate(demo, `
    ${panel}.querySelector("#chart-reviewed").click();
    ${panel}.querySelector('button[type="submit"]').click();
  `);
}

async function upload(demo, path) {
  const { result } = await demo.tab("Runtime.evaluate", { expression: `${panel}.querySelector('input[type="file"]')` });
  await demo.tab("DOM.setFileInputFiles", { files: [path], objectId: result.objectId });
}

test("the launcher queues the sample and files the stored ordered diagnoses after chart review", async t => {
  const demo = await openDemo(t);
  await queueSample(demo);
  assert.match(await evaluate(demo, `${panel}.querySelector("#filing-queue").textContent`), /diagnoses\.json/);
  assert.deepEqual(await evaluate(demo, `Array.from(${panel}.querySelectorAll("#queue-diagnoses li"), row => row.textContent)`),
    ["F33.1 · Primary · Medium", "F41.1 · Additional", "Z59.00 · Provisional"]);
  assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), true);
  assert.deepEqual((await demo.fixture.list()).documents, []);

  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed"`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-document-state").textContent`), "Last observed SmartCare document state · In Progress");
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  const saved = await demo.fixture.read();
  assert.equal(saved.clientId, clientId);
  assert.equal(saved.status, "verified");
  assert.deepEqual(saved.diagnoses, diagnoses.map(row => ({ ...row, severity: row.severity ?? "" })));
  await waitFor(demo, `!${panel}.querySelector('input[type="file"]').disabled`);
  const writes = demo.fixture.writes();
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Already filed"`);
  assert.deepEqual(demo.fixture.writes(), writes);
  assert.equal((await demo.fixture.list()).documents.length, 1);
});

test("malformed and wrong-chart files are rejected and a valid upload is queued locally", async t => {
  const files = await temporaryDirectory(t);
  const demo = await openDemo(t);
  const malformed = join(files, "malformed.json");
  const wrongChart = join(files, "wrong-chart.json");
  const matching = join(files, "request.json");
  await Promise.all([
    writeFile(malformed, '{"clientId":'),
    writeFile(wrongChart, JSON.stringify({ clientId: "14815", diagnoses })),
    writeFile(matching, JSON.stringify({ clientId, diagnoses }, null, 2)),
  ]);
  await upload(demo, malformed);
  await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("readable JSON")`);
  await upload(demo, wrongChart);
  await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("does not match")`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-entry").textContent`), "No queued requests");
  await upload(demo, matching);
  await waitFor(demo, `${panel}.querySelector("#queue-entry").textContent.includes("request.json")`);
  assert.deepEqual(demo.fixture.timeline, []);
});

test("the queue imports a client list and files only the diagnosis fields for the reviewed chart", async t => {
  const files = await temporaryDirectory(t);
  const demo = await openDemo(t);
  const clients = [
    {
      clientId,
      patient: { name: "Sample Patient A", externalId: "INTAKE-A" },
      encounter: { date: "2026-04-01", type: "Intake", note: "Synthetic encounter note" },
      diagnoses: diagnoses.map(row => ({ ...row, source: "Synthetic intake form" })),
    },
    { clientId: "14838", patient: { name: "Sample Patient B" }, diagnoses: [{ icd10: "F41.1", type: "Primary" }] },
    { clientId: "14873", patient: { name: "Sample Patient C" }, diagnoses: [{ icd10: "F33.1", type: "Primary" }] },
  ];
  const arrayFile = join(files, "clients.json");
  await writeFile(arrayFile, JSON.stringify(clients));
  await upload(demo, arrayFile);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Queued" &&
    !${panel}.querySelector('input[type="file"]').disabled`);
  assert.deepEqual(await evaluate(demo, `Array.from(${panel}.querySelectorAll("#queue-batches li"), row => row.textContent)`),
    ["Client 14824 · Queued", "Client 14838 · Queued", "Client 14873 · Queued"]);
  assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), true);
  assert.deepEqual(await evaluate(demo, `JSON.parse(${panel}.querySelector("#queue-history pre").textContent)`), clients[0]);
  assert.deepEqual(demo.fixture.timeline, []);

  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed" && !${panel}.querySelector("#close-panel").disabled`);
  const saved = await demo.fixture.read();
  assert.equal(saved.status, "verified");
  assert.equal(saved.clientId, clientId);
  assert.deepEqual(saved.diagnoses, diagnoses.map(row => ({ ...row, severity: row.severity ?? "" })));
  assert.equal((await demo.fixture.list()).documents.length, 1);
  assert.deepEqual(await evaluate(demo, `Array.from(${panel}.querySelectorAll("#active-batches li"), row => row.textContent)`),
    ["Client 14838 · Queued", "Client 14873 · Queued"]);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#batch-filing-history li").textContent`), "Client 14824 · Filed");
});

test("a 13-client batch resumes after restart and files each chart with its own diagnosis criteria", { timeout: 60000 }, async t => {
  const profile = await temporaryDirectory(t);
  const expectedRows = new Map(["Primary", "Additional", "Provisional"].flatMap((type, group) =>
    [undefined, "Low", "Medium", "High"].map((severity, index) => {
      const id = group === 0 && index === 0 ? clientId : String(50200 + group * 4 + index);
      const code = ["F33.1", "F41.1", "Z59.00"][group];
      const criteria = { icd10: code, type, severity: severity ?? "" };
      const rows = type === "Primary" ? [criteria] : [
        { icd10: "F33.1", type: "Primary", severity: "Low" }, criteria,
      ];
      return [id, rows];
    })));
  const path = join(examples, "simulated-variations.json");
  const { clients } = require(path);
  const cases = clients.map(input => ({ input, expected: expectedRows.get(input.clientId) }));
  const fixtures = cases.map(({ input, expected }) => simulateSmartCare(t, {
    pinned: true, clientId: input.clientId,
    beforeRequest: event => !expected && event.path === "ICDTenDiagnosisDocumentHandler.ashx" ? "[]" : undefined,
  }));
  let active = fixtures[0];
  const fixture = { ...fixtures[0], browser: {
    location: fixtures[0].browser.location,
    fetch: (...args) => active.browser.fetch(...args),
  } };
  let demo = await openDemo(t, { profile, pinned: true, fixture });
  await upload(demo, path);
  await waitFor(demo, `${panel}.querySelector("#queue-batches summary")?.textContent.includes("0 of 13 filed")`);
  assert.ok(fixtures.every(item => item.timeline.length === 0));

  for (const [index, { input, expected }] of cases.entries()) {
    active = fixtures[index];
    await evaluate(demo, `globalThis.ClientID = ${JSON.stringify(input.clientId)}`);
    await waitFor(demo, `${panel}.querySelector("#chart").textContent === ${JSON.stringify(`Current client ${input.clientId}`)} &&
      ${panel}.querySelector("#queue-status").textContent === "Queued" && !${panel}.querySelector('input[type="file"]').disabled`);
    assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), true);
    assert.deepEqual(await evaluate(demo, `JSON.parse(${panel}.querySelector("#queue-history pre").textContent)`), input);
    await reviewAndFile(demo);
    await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === ${JSON.stringify(expected ? "Filed" : "Failed")} &&
      !${panel}.querySelector("#close-panel").disabled`);
    if (expected) {
      const [saved, ...others] = active.state().documents;
      assert.equal(saved.status, "In Progress");
      assert.deepEqual(saved.rows, expected);
      assert.deepEqual(others, []);
      assert.equal(active.writes().filter(action => action === "update").length, 1);
    } else {
      assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /catalog returned no exact code match/i);
      assert.deepEqual(active.state().documents, []);
      assert.deepEqual(active.writes(), []);
    }
    assert.ok(fixtures.slice(index + 1).every(item => item.timeline.length === 0));
    if (index === 6) {
      await demo.close();
      await demo.done;
      active = fixtures[0];
      demo = await openDemo(t, { profile, pinned: true, fixture });
      assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-batches summary").textContent`), "simulated-variations.json · 6 of 13 filed");
    }
  }

  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-batches summary").textContent`), "simulated-variations.json · 12 of 13 filed");
  assert.match(await evaluate(demo, `${panel}.querySelector("#active-batches ul").textContent`), /^Client 50212 · Failed/);
  assert.equal(await evaluate(demo, `${panel}.querySelectorAll("#active-batches li").length`), 1);
  assert.equal(await evaluate(demo, `${panel}.querySelectorAll("#batch-filing-history li").length`), 12);
  await evaluate(demo, "globalThis.ApplicationLoggedInUserID = 52");
  await waitFor(demo, `${panel}.querySelector("#queue-batches").hidden &&
    ${panel}.querySelector("#queue-entry").textContent === "No queued requests"`);
});

test("invalid client lists report the entry and leave the entire batch out of the queue", async t => {
  const demo = await openDemo(t);
  const invalid = [
    ["empty-batch.json", "at least one client"],
    ["duplicate-client.json", "Client entry 2 repeats client ID"],
    ["numeric-client.json", "Client entry 2 · Provide clientId as a string"],
    ["empty-diagnoses.json", "Client entry 2 · Provide at least one diagnosis"],
    ["invalid-code-format.json", "invalid ICD-10 code format"],
    ["invalid-type.json", "needs a SmartCare diagnosis type"],
    ["invalid-severity.json", "needs a SmartCare severity"],
  ];
  for (const [filename, message] of invalid) {
    await upload(demo, join(examples, "rejected", filename));
    await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes(${JSON.stringify(message)}) &&
      !${panel}.querySelector('input[type="file"]').disabled`);
    assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-entry").textContent`), "No queued requests");
    assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-batches").hidden`), true);
    assert.deepEqual(demo.fixture.timeline, []);
  }
});

test("queue entries follow the current chart and operator, and a chart switch invalidates review", async t => {
  const demo = await openDemo(t);
  await queueSample(demo);
  await evaluate(demo, `${panel}.querySelector("#chart-reviewed").click()`);
  assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), false);

  await evaluate(demo, "void Object.assign(globalThis, {ApplicationLoggedInUserID: 1, ClientID: 14815, CurrentHistoryId: 8})");
  await waitFor(demo, `${panel}.querySelector("#chart").textContent === "Current client 14815"`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-entry").textContent.includes("diagnoses.json")`), false);

  await evaluate(demo, "void Object.assign(globalThis, {ClientID: 14824, CurrentHistoryId: 7})");
  await waitFor(demo, `${panel}.querySelector("#queue-entry").textContent === "No queued requests"`);
  await evaluate(demo, "globalThis.ApplicationLoggedInUserID = 51");
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Queued"`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#chart-reviewed").checked`), false);
  assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), true);
  assert.deepEqual(demo.fixture.timeline, []);

  await demo.tab("Page.navigate", { url: "https://smartcare.example/demo/chart.js" });
  await waitFor(demo, `location.pathname === "/demo/chart.js" && document.readyState === "complete"`);
  assert.equal(await evaluate(demo, `Boolean(${panel})`), false);
  assert.equal(await evaluate(demo, 'Object.getOwnPropertyNames(globalThis).some(key => key.startsWith("psyrinQueueSend_"))'), false);
  await demo.tab("Page.navigate", { url: demo.fixture.browser.location.href });
  await waitFor(demo, `${panel}?.querySelector("#queue-status").textContent === "Queued"`);
});

test("a verified result survives closing the panel and restarting the launcher", async t => {
  const profile = await temporaryDirectory(t);
  const first = await openDemo(t, { profile });
  await queueSample(first);
  await reviewAndFile(first);
  await waitFor(first, `${panel}.querySelector("#queue-status").textContent === "Filed" && !${panel}.querySelector("#close-panel").disabled`);
  await evaluate(first, `${panel}.querySelector("#close-panel").click(); smartCareOpenPanel()`);
  await waitFor(first, `!${panel}.querySelector("#queue-archive").disabled`);
  await evaluate(first, `${panel}.querySelector("#queue-archive").click()`);
  await waitFor(first, `${panel}.querySelector("#queue-status").textContent === "Filed"`);
  await first.close();
  await first.done;

  const restarted = await openDemo(t, { profile });
  assert.equal(await evaluate(restarted, `${panel}.querySelector("#queue-entry").textContent`), "No queued requests");
  await evaluate(restarted, `${panel}.querySelector("#queue-archive").click()`);
  assert.equal(await evaluate(restarted, `${panel}.querySelector("#queue-status").textContent`), "Filed");
  assert.match(await evaluate(restarted, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.deepEqual(restarted.fixture.timeline, []);
  if (process.platform !== "win32") {
    assert.equal((await stat(join(profile, "filing-queue-simulation.json"))).mode & 0o777, 0o600);
  }
  await restarted.close();
  await restarted.done;
});

test("the filing state survives interruption and the launcher restarts in Recovery required", { timeout: 15000 }, async t => {
  const profile = await temporaryDirectory(t);
  const blocked = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const first = await openDemo(t, { profile, fixtureOptions: {
    beforeRequest() {
      requested.resolve();
      return blocked.promise;
    },
  } });
  t.after(blocked.resolve);
  await queueSample(first);
  await evaluate(first, `
    ${panel}.querySelector("#chart-reviewed").click();
    ${panel}.querySelector("form").requestSubmit();
    ${panel}.querySelector("form").requestSubmit();
  `);
  await requested.promise;
  assert.equal(await evaluate(first, `${panel}.querySelector("#queue-status").textContent`), "Filing");
  assert.equal(first.fixture.timeline.length, 1);
  await first.close();
  blocked.resolve();
  await first.done;

  const restarted = await openDemo(t, { profile });
  assert.equal(await evaluate(restarted, `${panel}.querySelector("#queue-status").textContent`), "Recovery required");
  assert.match(await evaluate(restarted, `${panel}.querySelector("#queue-reason").textContent`), /Review Documents and Unsaved Changes/);
  assert.deepEqual(restarted.fixture.timeline, []);
  await restarted.close();
  await restarted.done;
});

test("a page reload keeps an unfinished batch from filing another client and protects the interrupted chart", { timeout: 15000 }, async t => {
  const files = await temporaryDirectory(t);
  const batch = join(files, "clients.json");
  await writeFile(batch, JSON.stringify([{ clientId, diagnoses }, { clientId: "14838", diagnoses }]));
  const blocked = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    beforeRequest() {
      requested.resolve();
      return blocked.promise;
    },
  } });
  t.after(blocked.resolve);
  await upload(demo, batch);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Queued" &&
    !${panel}.querySelector('input[type="file"]').disabled`);
  await reviewAndFile(demo);
  await requested.promise;
  try {
    assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-status").textContent`), "Filing");
    await evaluate(demo, "globalThis.initialQueueDocument = true");
    await demo.tab("Page.reload");
    await waitFor(demo, `!globalThis.initialQueueDocument && ${panel}?.querySelector("#queue-status").textContent === "Recovery required"`);
    assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /original SmartCare page.*Restart the launcher/);
    assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), true);
    assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-clear").disabled`), true);

    await evaluate(demo, "globalThis.ClientID = 14838");
    await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Queued" &&
      !${panel}.querySelector('input[type="file"]').disabled`);
    await reviewAndFile(demo);
    await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("already in progress for this batch")`);
    assert.equal(demo.fixture.timeline.length, 1);

    await evaluate(demo, "void Object.assign(globalThis, { ClientID: 14824, ApplicationLoggedInUserID: 52 })");
    await waitFor(demo, `${panel}.querySelector("#queue-entry").textContent === "No queued requests" &&
      !${panel}.querySelector('input[type="file"]').disabled`);
    await queueSample(demo);
    await reviewAndFile(demo);
    await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("already in progress")`);
    assert.equal(demo.fixture.timeline.length, 1);
  } finally {
    blocked.resolve();
  }
});

test("a competing Unsaved Changes item is shown as a conflict without a SmartCare write", async t => {
  const demo = await openDemo(t, { fixtureOptions: { pendingDraftId: "0" } });
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Conflict"`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), `Unsaved Changes item ${pendingId}`);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /already has pending work/);
  assert.deepEqual(demo.fixture.writes(), []);
});

test("the runner stays idle when the launcher cannot save the attempt", async t => {
  const profile = await temporaryDirectory(t);
  const demo = await openDemo(t, { profile });
  await queueSample(demo);
  const file = join(profile, "filing-queue-simulation.json");
  await rename(file, `${file}.backup`);
  await mkdir(file);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("could not save")`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-status").textContent`), "Queued");
  assert.deepEqual(demo.fixture.timeline, []);
  await demo.close();
  await demo.done;
});

test("a result stays visible when the launcher cannot save it, then restarts in recovery", { timeout: 15000 }, async t => {
  const profile = await temporaryDirectory(t);
  const blocked = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const demo = await openDemo(t, { profile, fixtureOptions: {
    beforeRequest() {
      requested.resolve();
      return blocked.promise;
    },
  } });
  t.after(blocked.resolve);
  await queueSample(demo);
  await reviewAndFile(demo);
  await requested.promise;
  const file = join(profile, "filing-queue-simulation.json");
  await rename(file, `${file}.backup`);
  await mkdir(file);
  blocked.resolve();
  await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("could not save it")`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-status").textContent`), "Filed");
  assert.equal((await demo.fixture.read()).status, "verified");
  await demo.close();
  await demo.done;
  await rmdir(file);
  await rename(`${file}.backup`, file);

  const restarted = await openDemo(t, { profile });
  assert.equal(await evaluate(restarted, `${panel}.querySelector("#queue-status").textContent`), "Recovery required");
  assert.deepEqual(restarted.fixture.timeline, []);
  await restarted.close();
  await restarted.done;
});

test("filing automatically archives the request and keeps its original JSON and checkpoint", async t => {
  const demo = await openDemo(t);
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed" && !${panel}.querySelector("#close-panel").disabled`);
  const requests = demo.fixture.timeline.length;
  const checkpoint = await evaluate(demo, "JSON.stringify(localStorage)");

  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-archive").checked`), true);
  await evaluate(demo, `${panel}.querySelector("#queue-archive").click()`);
  await waitFor(demo, `${panel}.querySelector("#queue-entry").textContent === "No queued requests"`);
  await evaluate(demo, `${panel}.querySelector("#queue-archive").click()`);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed"`);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-history").textContent`), /Original · diagnoses\.json[\s\S]*Filed/);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-history pre").textContent`), /"clientId": "14824"/);
  assert.equal(await evaluate(demo, "JSON.stringify(localStorage)"), checkpoint);
  assert.equal(demo.fixture.timeline.length, requests);
});

test("Retry uses the selected stored JSON after fresh chart review and verifies the same draft", async t => {
  const demo = await openDemo(t);
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed" && !${panel}.querySelector("#close-panel").disabled`);
  const writes = demo.fixture.writes();
  assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').textContent`), "Retry");
  assert.equal(await evaluate(demo, `${panel}.querySelector('button[type="submit"]').disabled`), true);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Already filed"`);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.equal((await demo.fixture.list()).documents.length, 1);
  assert.deepEqual(demo.fixture.writes(), writes);
});

const correctedRows = [
  { icd10: "F33.1", type: "Primary", severity: "Low" },
  { icd10: "Z59.00", type: "Additional" },
  { icd10: "F41.1", type: "Provisional" },
];

async function selectCorrection(t, demo, rows = correctedRows, filename = "corrected.json") {
  const path = join(await temporaryDirectory(t), filename);
  const json = JSON.stringify({ clientId, diagnoses: rows }, null, 2);
  await writeFile(path, json);
  const { result } = await demo.tab("Runtime.evaluate", { expression: `${panel}.querySelector("#queue-amendment-file")` });
  assert.ok(result.objectId, "The panel offers a corrected JSON upload on a verified request");
  await demo.tab("DOM.setFileInputFiles", { files: [path], objectId: result.objectId });
  await waitFor(demo, `!${panel}.querySelector("#queue-refile-confirmation").hidden`);
  return json;
}

async function confirmCorrection(demo) {
  await evaluate(demo, `
    ${panel}.querySelector("#chart-reviewed").click();
    ${panel}.querySelector("#queue-refile-confirm").click();
  `);
}

test("checked Refile previews the corrected rows and verifies the same unsigned document", async t => {
  const demo = await openDemo(t, { pinned: true });
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed" && !${panel}.querySelector("#close-panel").disabled`);
  const writes = demo.fixture.writes();
  const json = await selectCorrection(t, demo);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-refile-confirmation").textContent`), new RegExp(documentId));
  assert.deepEqual(await evaluate(demo, `Array.from(${panel}.querySelectorAll("#queue-amendment-rows li"), row => row.textContent)`),
    ["F33.1 · Primary · Low", "Z59.00 · Additional", "F41.1 · Provisional"]);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-refile-confirm").disabled`), true);
  assert.deepEqual(demo.fixture.writes(), writes);

  await confirmCorrection(demo);
  await waitFor(demo, `${panel}.querySelector("#queue-status").textContent === "Filed" && !${panel}.querySelector("#close-panel").disabled`);
  assert.deepEqual(demo.fixture.state().documents.map(({ documentId, status, rows }) => ({ documentId, status, rows })), [
    { documentId, status: "In Progress", rows: correctedRows.map(row => ({ ...row, severity: row.severity ?? "" })) },
  ]);
  assert.deepEqual(demo.fixture.writes().slice(writes.length), [
    "DeleteCustomGrid", "DeleteCustomGrid", "DeleteCustomGrid",
    "InsertCustomGrid", "InsertCustomGrid", "InsertCustomGrid", "Autosave", "update",
  ]);
  const history = await evaluate(demo, `Array.from(${panel}.querySelectorAll("#queue-history pre"), item => item.textContent)`);
  assert.deepEqual(JSON.parse(history[0]), { clientId, diagnoses });
  assert.equal(history[1], json);
  const correctedWrites = demo.fixture.writes();
  await reviewAndFile(demo);
  await waitFor(demo, finished("Already filed"));
  assert.deepEqual(demo.fixture.writes(), correctedWrites);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  await selectStoredInput(demo, 1);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-outcome-input").textContent`), /Latest attempt used Amendment 1 · corrected\.json/);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Conflict"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /selected JSON differs/);
  assert.deepEqual(demo.fixture.writes(), correctedWrites);

  await selectCorrection(t, demo, diagnoses, "second-amendment.json");
  await confirmCorrection(demo);
  await waitFor(demo, finished("Filed"));
  assert.deepEqual(demo.fixture.state().documents.map(({ documentId, rows }) => ({ documentId, rows })),
    [{ documentId, rows: storedRows(diagnoses) }]);
  assert.deepEqual(await evaluate(demo, `Array.from(${panel}.querySelectorAll("#queue-history pre"), item => JSON.parse(item.textContent).diagnoses)`),
    [diagnoses, correctedRows, diagnoses]);
});

const clinicianRows = [{ ...diagnoses[0], severity: "High" }, ...diagnoses.slice(1)];
const storedRows = rows => rows.map(row => ({ ...row, severity: row.severity ?? "" }));
const finished = status => `${panel}.querySelector("#queue-status").textContent === ${JSON.stringify(status)} &&
  !${panel}.querySelector("#close-panel").disabled`;

async function selectStoredInput(demo, version) {
  await evaluate(demo, `
    const input = ${panel}.querySelector("#queue-input");
    input.value = ${JSON.stringify(String(version))};
    input.dispatchEvent(new Event("change", { bubbles: true }));
  `);
}

async function fileSample(demo) {
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Filed"));
}

test("checked Refile replaces ordered rows using the native unsigned update without autosaving", async t => {
  const demo = await openDemo(t, { pinned: true, fixtureOptions: { legacyAmendments: false, overlaySavedEditor: true } });
  await fileSample(demo);
  const changedRows = [
    { icd10: "Z59.00", type: "Primary" },
    { icd10: "F33.1", type: "Additional", severity: "Low" },
    { icd10: "F41.1", type: "Provisional" },
    { icd10: "Z59.00", type: "Additional" },
  ];
  const writes = demo.fixture.writes().length;
  await selectCorrection(t, demo, changedRows);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Filed"));
  assert.deepEqual(demo.fixture.writes().slice(writes), ["update"]);
  assert.deepEqual(demo.fixture.state().documents.map(({ documentId, status, rows }) => ({ documentId, status, rows })),
    [{ documentId, status: "In Progress", rows: storedRows(changedRows) }]);
  assert.equal(demo.fixture.state().pending, undefined);

  await selectCorrection(t, demo, correctedRows);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Filed"));
  assert.deepEqual(demo.fixture.state().documents.map(doc => doc.rows), [storedRows(correctedRows)]);
  assert.deepEqual(demo.fixture.writes().slice(writes), ["update", "update"]);
});

test("checked Refile detects a same-version edit before the native unsigned update", async t => {
  let demo, arm = false, reads = 0;
  demo = await openDemo(t, { pinned: true, fixtureOptions: {
    legacyAmendments: false, overlaySavedEditor: true,
    afterRequest({ path, action }) {
      if (arm && path === "Documents.aspx" && action === "" && ++reads === 2) demo.fixture.editSaved(clinicianRows);
    },
  } });
  await fileSample(demo);
  const writes = demo.fixture.writes();
  await selectCorrection(t, demo);
  arm = true;
  await confirmCorrection(demo);
  await waitFor(demo, finished("Conflict with filed JSON"));
  assert.deepEqual(demo.fixture.state().documents.map(doc => doc.rows), [storedRows(clinicianRows)]);
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("Retry verifies a native checked refile after SmartCare loses the update response", async t => {
  let updates = 0;
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    legacyAmendments: false, overlaySavedEditor: true,
    afterRequest({ action }) {
      if (action === "update" && ++updates === 2) throw new Error("The native update response was lost.");
    },
  } });
  await fileSample(demo);
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Recovery required"));
  const writes = demo.fixture.writes();
  await reviewAndFile(demo);
  await waitFor(demo, finished("Already filed"));
  assert.deepEqual(demo.fixture.writes(), writes);
  assert.deepEqual(demo.fixture.state().documents.map(({ documentId, status, rows }) => ({ documentId, status, rows })),
    [{ documentId, status: "In Progress", rows: storedRows(correctedRows) }]);
  assert.equal(demo.fixture.state().pending, undefined);
});

test("Retry after interrupted staging verifies the original draft and lets the operator refile explicitly", async t => {
  let interrupt = true;
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    beforeRequest({ action }) {
      if (interrupt && action === "DeleteCustomGrid") {
        interrupt = false;
        throw new Error("The staging request failed.");
      }
    },
  } });
  await fileSample(demo);
  const original = demo.fixture.state();
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.deepEqual(demo.fixture.state(), original);
  const writes = demo.fixture.writes();

  await reviewAndFile(demo);
  await waitFor(demo, finished("Failed"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /original rows.*Confirm refile/);
  assert.deepEqual(demo.fixture.state(), original);
  assert.deepEqual(demo.fixture.writes(), writes);

  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Filed"));
  assert.deepEqual(demo.fixture.state().documents.map(({ documentId, status, rows }) => ({ documentId, status, rows })),
    [{ documentId, status: "In Progress", rows: storedRows(correctedRows) }]);
});

test("Retry reconciles an explicitly discarded amendment after the saved editor was masked by autosave", async t => {
  const demo = await openDemo(t, { pinned: true, fixtureOptions: { overlaySavedEditor: true } });
  await fileSample(demo);
  const original = demo.fixture.state().documents;
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /saved draft or revision/);
  assert.equal(demo.fixture.writes().at(-1), "Autosave");
  const writes = demo.fixture.writes();
  await reviewAndFile(demo);
  await waitFor(demo, `!${panel}.querySelector("#recovery").hidden && !${panel}.querySelector("#close-panel").disabled`);

  await evaluate(demo, `${panel}.querySelector("#discard-confirmed").click()`);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.ok(demo.fixture.state().pending, "Confirmation cannot bypass a pending edit that still exists.");

  demo.fixture.discardPending(pendingId);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /Confirm the discard/);

  await evaluate(demo, `${panel}.querySelector("#discard-confirmed").click()`);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Failed"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /pending correction was discarded.*Confirm refile/);
  assert.deepEqual(demo.fixture.state(), { documents: original, pending: undefined });
  assert.deepEqual(demo.fixture.writes(), writes);

  await evaluate(demo, `
    const originalInput = ${panel}.querySelector("#queue-input");
    originalInput.value = "1";
    originalInput.dispatchEvent(new Event("change"));
  `);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Already filed"));
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("Retry independently validates and reads back a correction whose update response was lost", async t => {
  let updates = 0;
  let rejectValidation = true;
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    beforeRequest({ action }) {
      if (action === "validatedocument" && rejectValidation) return "Validation unavailable";
    },
    afterRequest({ action }) {
      if (action === "update" && ++updates === 2) throw new Error("The update response was lost.");
    },
  } });
  await fileSample(demo);
  const original = demo.fixture.state().documents[0];
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Recovery required"));
  const saved = demo.fixture.state();
  assert.equal(saved.pending, undefined);
  assert.deepEqual(saved.documents.map(({ documentId, status, version, rows }) => ({ documentId, status, version, rows })),
    [{ documentId, status: "In Progress", version: original.version, rows: storedRows(correctedRows) }]);
  assert.notEqual(saved.documents[0].modified, original.modified);
  const writes = demo.fixture.writes();

  await reviewAndFile(demo);
  await waitFor(demo, finished("Recovery required"));
  rejectValidation = false;
  const beforeRetry = demo.fixture.timeline.length;
  await reviewAndFile(demo);
  await waitFor(demo, finished("Already filed"));
  const requests = demo.fixture.timeline.slice(beforeRetry);
  const validation = requests.findIndex(request => request.action === "validatedocument");
  assert.ok(validation >= 0);
  assert.ok(requests.slice(validation + 1).some(({ path, action }) => path === "Documents.aspx" && action === ""));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.deepEqual(demo.fixture.state(), saved);
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("Retry of the original JSON refreshes the proof after a verified validation rollback", async t => {
  let reject = false;
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    rejectUpdate() {
      const rejected = reject;
      reject = false;
      return rejected;
    },
  } });
  await fileSample(demo);
  const original = demo.fixture.state().documents[0];
  reject = true;
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Failed"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /original rows were restored/);
  const restored = demo.fixture.state();
  assert.equal(restored.pending, undefined);
  assert.notEqual(restored.documents[0].modified, original.modified);
  assert.deepEqual(restored.documents, [{ ...original, modified: restored.documents[0].modified }]);
  const writes = demo.fixture.writes();

  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.deepEqual(demo.fixture.writes(), writes);
  await selectStoredInput(demo, 1);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Already filed"));
  assert.deepEqual(demo.fixture.state(), restored);
  assert.deepEqual(demo.fixture.writes(), writes);

  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Filed"));
  assert.deepEqual(demo.fixture.state().documents.map(({ documentId, rows }) => ({ documentId, rows })),
    [{ documentId, rows: storedRows(correctedRows) }]);
});

test("Retry verifies a saved amendment after the local result failed to persist and Chrome restarted", async t => {
  const profile = await temporaryDirectory(t);
  const saved = Promise.withResolvers();
  const respond = Promise.withResolvers();
  let updates = 0;
  const fixture = simulateSmartCare(t, { pinned: true, afterRequest({ action }) {
    if (action === "update" && ++updates === 2) {
      saved.resolve();
      return respond.promise;
    }
  } });
  t.after(respond.resolve);
  const demo = await openDemo(t, { pinned: true, profile, fixture });
  await fileSample(demo);
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await saved.promise;
  const path = join(profile, "filing-queue-correction-simulation.json");
  await rename(path, `${path}.backup`);
  await mkdir(path);
  respond.resolve();
  await waitFor(demo, `${panel}.querySelector("#queue-message").textContent.includes("could not save it")`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-status").textContent`), "Filed");
  const corrected = fixture.state();
  const writes = fixture.writes();
  await demo.close();
  await demo.done;
  await rmdir(path);
  await rename(`${path}.backup`, path);

  const restarted = await openDemo(t, { pinned: true, profile, fixture });
  await waitFor(restarted, finished("Recovery required"));
  const beforeRetry = fixture.timeline.length;
  await reviewAndFile(restarted);
  await waitFor(restarted, finished("Already filed"));
  assert.ok(fixture.timeline.slice(beforeRetry).some(({ action }) => action === "validatedocument"));
  assert.match(await evaluate(restarted, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.deepEqual(corrected.documents.map(({ documentId, status, rows }) => ({ documentId, status, rows })),
    [{ documentId, status: "In Progress", rows: storedRows(correctedRows) }]);
  assert.equal(corrected.pending, undefined);
  assert.deepEqual(fixture.state(), corrected);
  assert.deepEqual(fixture.writes(), writes);
  await restarted.close();
  await restarted.done;
});

test("a clinician edit during initial filing is retained and the retry verifies no false success", async t => {
  let demo;
  demo = await openDemo(t, { pinned: true, fixtureOptions: {
    afterRequest({ action }) {
      if (action === "update") demo.fixture.editSaved(clinicianRows);
    },
  } });
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Recovery required"));
  const writes = demo.fixture.writes();
  await reviewAndFile(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /Review Documents and Unsaved Changes/);
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.deepEqual(demo.fixture.writes(), writes);
  assert.deepEqual(demo.fixture.state().documents.map(doc => doc.rows), [storedRows(clinicianRows)]);
});

test("a later same-version clinician edit blocks correction and retains both inputs through archive and restart", async t => {
  const profile = await temporaryDirectory(t);
  const demo = await openDemo(t, { pinned: true, profile });
  await fileSample(demo);
  const writes = demo.fixture.writes();
  await evaluate(demo, 'document.getElementById("clinician-edit").click()');
  await waitFor(demo, 'document.getElementById("simulated-edit-result").textContent.includes("same document version")');
  const outsideEdit = demo.fixture.state();
  await evaluate(demo, 'document.getElementById("use-correction").click()');
  await waitFor(demo, `!${panel}.querySelector("#queue-refile-confirmation").hidden`);
  const json = JSON.stringify({ clientId, diagnoses: correctedRows }, null, 2);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Conflict with filed JSON"));
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-document-state").textContent`), "Last observed SmartCare document state · In Progress");
  await evaluate(demo, 'document.getElementById("review-documents").click()');
  assert.equal(await waitFor(demo, 'document.getElementById("simulated-documents").textContent'),
    `Document ${documentId} · In Progress\nF33.1 · Primary · High\nF41.1 · Additional\nZ59.00 · Provisional`);
  assert.deepEqual(demo.fixture.writes(), writes);
  assert.deepEqual(demo.fixture.state(), outsideEdit);

  await evaluate(demo, `${panel}.querySelector("#queue-clear").click()`);
  await waitFor(demo, `${panel}.querySelector("#queue-entry").textContent === "No queued requests"`);
  await demo.close();
  await demo.done;
  const restarted = await openDemo(t, { pinned: true, profile });
  await evaluate(restarted, `${panel}.querySelector("#queue-archive").click()`);
  await waitFor(restarted, finished("Conflict with filed JSON"));
  const history = await evaluate(restarted, `Array.from(${panel}.querySelectorAll("#queue-history details"),
    item => ({ json: item.querySelector("pre").textContent, result: item.querySelector("p").textContent }))`);
  assert.deepEqual(JSON.parse(history[0].json), { clientId, diagnoses });
  assert.match(history[0].result, new RegExp(`Filed · Document ${documentId}`));
  assert.equal(history[1].json, json);
  assert.match(history[1].result, /Conflict with filed JSON/);
  assert.deepEqual(restarted.fixture.timeline, []);
});

test("a pending editor for the verified document blocks refiling without touching saved or pending rows", async t => {
  const demo = await openDemo(t, { pinned: true });
  await fileSample(demo);
  demo.fixture.addPending(clinicianRows);
  const writes = demo.fixture.writes();
  const outsideEdit = demo.fixture.state();
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Conflict"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(`Unsaved Changes item ${pendingId}`));
  assert.deepEqual(demo.fixture.state(), outsideEdit);
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("the pinned runner checks saved rows again after autosave and before updating the document", async t => {
  let demo;
  let editDuringCorrection = false;
  demo = await openDemo(t, { pinned: true, fixtureOptions: {
    afterRequest({ action }) {
      if (editDuringCorrection && action === "Autosave") demo.fixture.editSaved(clinicianRows);
    },
  } });
  await fileSample(demo);
  const writes = demo.fixture.writes().length;
  editDuringCorrection = true;
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Conflict with filed JSON"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(`Unsaved Changes item ${pendingId}`));
  assert.equal(demo.fixture.writes().slice(writes).at(-1), "Autosave");
  assert.deepEqual(demo.fixture.state().documents.map(doc => doc.rows), [storedRows(clinicianRows)]);
  const afterConflict = demo.fixture.state();
  const afterWrites = demo.fixture.writes();
  await reviewAndFile(demo);
  await waitFor(demo, finished("Recovery required"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(`Unsaved Changes item ${pendingId}`));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /Open the listed item.*compare.*clinician/);
  const legacyRetry = await demo.tab("Runtime.evaluate", {
    expression: `smartCareFileDiagnosisDraft(${JSON.stringify({ clientId, diagnoses: correctedRows })})`,
    awaitPromise: true, returnByValue: true,
  });
  assert.ifError(legacyRetry.exceptionDetails);
  assert.equal(legacyRetry.result.value.status, "recovery_required");
  assert.deepEqual(demo.fixture.state(), afterConflict);
  assert.deepEqual(demo.fixture.writes(), afterWrites);
});

test("an unreadable Documents list leaves a prior verified filing in recovery without claiming divergence", async t => {
  let unreadable = false;
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    beforeRequest({ path }) {
      if (unreadable && path === "List.aspx") return "Documents unavailable";
    },
  } });
  await fileSample(demo);
  unreadable = true;
  const writes = demo.fixture.writes();
  await reviewAndFile(demo);
  await waitFor(demo, `!${panel}.querySelector("#close-panel").disabled`);
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-status").textContent`), "Recovery required");
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-document-state").textContent`), "Last observed SmartCare document state · In Progress");
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("the latest filing outcome and a subsequently observed signed status are shown separately", async t => {
  const demo = await openDemo(t, { pinned: true });
  await fileSample(demo);
  const writes = demo.fixture.writes();
  demo.fixture.editSaved(diagnoses, { status: "Signed" });
  await reviewAndFile(demo);
  await waitFor(demo, finished("Conflict with filed JSON"));
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-document-state").textContent`), "Last observed SmartCare document state · Signed");
  assert.deepEqual(demo.fixture.state().documents.map(doc => doc.status), ["Signed"]);
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("an exact match on an unowned draft can satisfy filing but cannot be corrected", async t => {
  const demo = await openDemo(t, { pinned: true, fixtureOptions: {
    documents: [{ documentId, status: "In Progress", version: "1", rows: storedRows(diagnoses) }],
  } });
  await queueSample(demo);
  await reviewAndFile(demo);
  await waitFor(demo, finished("Already filed"));
  const before = demo.fixture.state();
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Conflict"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /ownership/);
  assert.deepEqual(demo.fixture.state(), before);
  assert.deepEqual(demo.fixture.writes(), []);
});

test("a new revision with the same ordered rows blocks checked Refile", async t => {
  const demo = await openDemo(t, { pinned: true });
  await fileSample(demo);
  demo.fixture.editSaved(diagnoses, { revision: true });
  const before = demo.fixture.state();
  const writes = demo.fixture.writes();
  await selectCorrection(t, demo);
  await confirmCorrection(demo);
  await waitFor(demo, finished("Conflict"));
  assert.match(await evaluate(demo, `${panel}.querySelector("#queue-reason").textContent`), /saved version or revision changed/);
  assert.deepEqual(demo.fixture.state(), before);
  assert.deepEqual(demo.fixture.writes(), writes);
});

test("checked Refile cannot create a document after the fixture and checkpoint restart", async t => {
  const profile = await temporaryDirectory(t);
  const demo = await openDemo(t, { pinned: true, profile });
  await fileSample(demo);
  await demo.close();
  await demo.done;

  const restarted = await openDemo(t, { pinned: true, profile });
  await evaluate(restarted, `${panel}.querySelector("#queue-archive").click()`);
  await waitFor(restarted, finished("Filed"));
  await selectCorrection(t, restarted);
  await confirmCorrection(restarted);
  await waitFor(restarted, finished("Recovery required"));
  assert.match(await evaluate(restarted, `${panel}.querySelector("#queue-evidence").textContent`), new RegExp(documentId));
  assert.deepEqual(restarted.fixture.state().documents, []);
  assert.deepEqual(restarted.fixture.writes(), []);
});
