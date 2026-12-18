const assert = require("node:assert/strict");
const { mkdir, mkdtemp, rename, rm, rmdir, stat, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const test = require("node:test");
const { startDemo } = require("../scripts/smartcare-demo.cjs");
const { clientId, diagnoses, documentId, pendingId } = require("./helpers/smartcare-filing.cjs");

const panel = 'document.getElementById("psyrin-smartcare-panel")?.shadowRoot';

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
  const demo = await startDemo({ headless: true, ...options, profile });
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
  assert.equal(await evaluate(demo, `${panel}.querySelector("#queue-document-state").textContent`), "SmartCare document state · In Progress");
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
  await waitFor(first, `${panel}.querySelector("#queue-status").textContent === "Filed"`);
  await first.close();
  await first.done;

  const restarted = await openDemo(t, { profile });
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

test("an interrupted attempt blocks another operator from filing on the same chart", { timeout: 15000 }, async t => {
  const blocked = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const demo = await openDemo(t, { fixtureOptions: {
    beforeRequest() {
      requested.resolve();
      return blocked.promise;
    },
  } });
  t.after(blocked.resolve);
  await queueSample(demo);
  await reviewAndFile(demo);
  await requested.promise;
  try {
    await evaluate(demo, "globalThis.initialQueueDocument = true");
    await demo.tab("Page.reload");
    await waitFor(demo, `!globalThis.initialQueueDocument && ${panel}?.querySelector("#queue-status").textContent === "Filing"`);
    await evaluate(demo, "globalThis.ApplicationLoggedInUserID = 52");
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
