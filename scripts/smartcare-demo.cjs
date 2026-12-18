const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { existsSync } = require("node:fs");
const { mkdir } = require("node:fs/promises");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { hiddenInput, panelSource } = require("../tests/helpers/smartcare-browser.cjs");
const { chartContext, clientId, diagnoses, simulateSmartCare } = require("../tests/helpers/smartcare-filing.cjs");
const { buildSandboxPanel } = require("./build-smartcare-sandbox.cjs");
const { createFilingQueue } = require("./smartcare-filing-queue.cjs");
const { attachFilingQueue } = require("./smartcare-queue-connection.cjs");

const sandboxUrl = new URL("https://dtappleseedsc.smartcarenet.com/AppleseedSmartcareTrain/");

function chromeExecutable() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (process.platform === "darwin") return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (process.platform === "win32") {
    return [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
      .filter(Boolean)
      .map(directory => join(directory, "Google", "Chrome", "Application", "chrome.exe"))
      .find(existsSync) ?? "chrome.exe";
  }
  return "google-chrome";
}

function connect(chrome) {
  const pending = new Map();
  const events = new EventEmitter();
  let id = 0;
  let buffer = "";
  const closed = once(chrome, "close");
  const rejectPending = error => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  chrome.once("error", rejectPending);
  chrome.once("close", () => rejectPending(new Error("Chrome closed.")));
  chrome.stdio[4].setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\0")) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const request = pending.get(message.id);
      if (request) {
        pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
      } else if (message.method) {
        events.emit(message.method, message.params, message.sessionId);
      }
    }
  });

  function send(method, params, sessionId) {
    return new Promise((resolve, reject) => {
      const number = ++id;
      pending.set(number, { resolve, reject });
      chrome.stdio[3].write(JSON.stringify({ id: number, method, params, sessionId }) + "\0", error => {
        if (error && pending.delete(number)) reject(error);
      });
    });
  }

  return { send, events, closed };
}

function selectSample(input, sample, filename = "diagnoses.json") {
  if (input.disabled) return;
  const file = new File([JSON.stringify(sample, null, 2)], filename, { type: "application/json" });
  const selection = new DataTransfer();
  selection.items.add(file);
  input.files = selection.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function demoPages(browser, pinned) {
  const corrected = [
    { icd10: "F33.1", type: "Primary", severity: "Low" },
    { icd10: "Z59.00", type: "Additional" },
    { icd10: "F41.1", type: "Provisional" },
  ];
  const chart = `<!doctype html>
    <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>SmartCare filing demo</title>
    <style>
      body { margin: 0; background: #eef4f6; color: #162c3b; font: 16px/1.5 system-ui, sans-serif; }
      header { padding: 16px 32px; background: #143445; color: white; font-weight: 650; }
      main { margin: 36px 32px; max-width: 34rem; }
      h1 { font-size: 28px; margin-bottom: 8px; }
      button { font: inherit; font-weight: 650; color: white; background: #076c70;
        border: 0; border-radius: 6px; padding: 8px 14px; cursor: pointer; }
      #simulated-documents { display: block; white-space: pre-wrap; margin-top: 12px; }
    </style>
    <script src="/demo/chart.js" defer></script>
    </head><body><header>SmartCare filing demo</header><main>
    <h1>${chartContext.CurrentClientName} · ${clientId}</h1>
    <p>Simulated chart. Use the sample to file and verify an unsigned draft.</p>
    <button id="use-sample" type="button">Use sample JSON</button>
    ${pinned ? `<button id="use-correction" type="button">Use corrected sample JSON</button>
      <button id="clinician-edit" type="button">Save simulated clinician edit</button>
      <p id="simulated-edit-result" role="status"></p>
      <button id="review-documents" type="button">Review simulated Documents</button>
      <output id="simulated-documents"></output>` : ""}
    </main>
    ${hiddenInput("ctl00_hiddenFieldHistoryXML", "<History/>")}
    ${hiddenInput("BrowserWindowTimeStamp", "demo-tab")}
    </body></html>`;

  const setup = `Object.assign(globalThis, ${JSON.stringify(chartContext)});
    document.querySelector("#use-sample").addEventListener("click", () => {
      smartCareOpenPanel();
      const input = document.getElementById("psyrin-smartcare-panel").shadowRoot.querySelector('input[type="file"]');
      (${selectSample.toString()})(input, ${JSON.stringify({ clientId, diagnoses })});
    });
    ${pinned ? `document.querySelector("#use-correction").addEventListener("click", () => {
      smartCareOpenPanel();
      const input = document.getElementById("psyrin-smartcare-panel").shadowRoot.querySelector("#queue-amendment-file");
      (${selectSample.toString()})(input, ${JSON.stringify({ clientId, diagnoses: corrected })}, "corrected.json");
    });
    document.querySelector("#clinician-edit").addEventListener("click", async () => {
      const response = await fetch("/demo/clinician-edit", { method: "POST" });
      document.querySelector("#simulated-edit-result").textContent = await response.text();
    });
    document.querySelector("#review-documents").addEventListener("click", async () => {
      const response = await fetch("/demo/documents");
      const documents = await response.json();
      document.querySelector("#simulated-documents").textContent = documents.map(({ documentId, status, rows }) =>
        ["Document " + documentId + " · " + status, ...rows.map(({ icd10, type, severity }) =>
          [icd10, type, severity].filter(Boolean).join(" · "))].join("\\n")
      ).join("\\n\\n") || "No saved Diagnosis Documents";
    });` : ""}`;

  return new Map([
    [browser.location.pathname, { body: chart, contentType: "text/html; charset=utf-8" }],
    ["/demo/chart.js", { body: setup, contentType: "text/javascript; charset=utf-8" }],
  ]);
}

async function simulation(cleanups, options, pinned, fixture) {
  fixture ??= simulateSmartCare({ after: cleanup => cleanups.push(cleanup) }, {
    beforeRequest: () => delay(45),
    ...options,
    pinned,
  });
  const { browser } = fixture;
  const pages = demoPages(browser, pinned);

  async function prepare(tab, events, sessionId) {
    async function respond({ requestId, request }) {
      const url = new URL(request.url);
      if (url.origin !== browser.location.origin) {
        await tab("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        return;
      }
      const asset = request.method === "GET" ? pages.get(url.pathname) : undefined;
      let body = asset?.body ?? "";
      let status = asset ? 200 : 404;
      let contentType = asset?.contentType ?? "text/plain; charset=utf-8";
      if (pinned && request.method === "POST" && url.pathname === "/demo/clinician-edit") {
        try {
          fixture.editSaved([{ ...diagnoses[0], severity: "High" }, ...diagnoses.slice(1)]);
          body = "Clinician edit saved with the same document version.";
          status = 200;
        } catch {
          body = "File a draft before simulating an edit.";
          status = 409;
        }
      } else if (pinned && request.method === "GET" && url.pathname === "/demo/documents") {
        body = JSON.stringify(fixture.state().documents);
        contentType = "application/json";
        status = 200;
      } else if (request.method === "POST") {
        try {
          const response = await browser.fetch(request.url, {
            method: "POST", credentials: "same-origin", headers: request.headers, body: request.postData,
          });
          body = await response.text();
          status = response.status;
        } catch {
          status = 400;
        }
      }
      await tab("Fetch.fulfillRequest", {
        requestId, responseCode: status, body: Buffer.from(body).toString("base64"),
        responseHeaders: [{ name: "Content-Type", value: contentType }],
      });
    }

    events.on("Fetch.requestPaused", (request, session) => {
      if (session === sessionId) respond(request).catch(() => {});
    });
    await tab("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  }

  return {
    url: browser.location.href, application: browser.location.href, fixture, prepare,
    flags: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"],
    source: pinned
      ? await sandboxPanelFor(new URL("../", browser.location), !options?.legacyAmendments)
      : `document.addEventListener("DOMContentLoaded", () => { ${panelSource(browser)}\n }, { once: true });`,
  };
}

async function sandboxPanelSource() {
  return sandboxPanelFor(sandboxUrl);
}

async function sandboxPanelFor(applicationUrl, directRefile = true) {
  const bundle = await buildSandboxPanel();
  const path = `${applicationUrl.pathname}BasePages/Application.aspx`;
  return `(() => {
    const origin = ${JSON.stringify(applicationUrl.origin)};
    const appPath = ${JSON.stringify(path)};
    const application = ${JSON.stringify(applicationUrl.pathname)};
    const sandboxQueuePanel = true;
    const sandboxDirectRefile = ${directRefile};
    const onTrainingPage = () => location.origin === origin && location.pathname === appPath;
    if (window !== top || !onTrainingPage()) return;
    const sendRequest = globalThis.fetch.bind(globalThis);
    function fetch(input, options) {
      const target = new URL(input, location.href);
      if (!onTrainingPage() || target.origin !== origin || !target.pathname.startsWith(application)) {
        throw new Error("The sandbox runner can only issue requests to the SmartCare training application.");
      }
      return sendRequest(target, { ...options, credentials: "same-origin", mode: "same-origin", redirect: "error" });
    }
    const waitForChart = setInterval(() => {
      if (!onTrainingPage() || !document.body || !/^[1-9]\\d*$/.test(String(globalThis.ClientID)) ||
          !document.querySelector("#BrowserWindowTimeStamp")?.value || !globalThis.CurrentClientName ||
          !/^[1-9]\\d*$/.test(String(globalThis.CurrentHistoryId)) ||
          !/^[1-9]\\d*$/.test(String(globalThis.ApplicationLoggedInUserID))) return;
      clearInterval(waitForChart);
      ${bundle}
      const openPanel = globalThis.smartCareOpenPanel;
      globalThis.smartCareOpenPanel = () => {
        if (!onTrainingPage()) return;
        openPanel();
        const panel = document.getElementById("psyrin-smartcare-panel").shadowRoot;
        if (panel.querySelector("#use-sample")) return;
        const input = panel.querySelector('input[type="file"]');
        const button = document.createElement("button");
        button.id = "use-sample";
        button.type = "button";
        button.textContent = "Use sample JSON";
        button.addEventListener("click", () => {
          const clientId = String(globalThis.ClientID);
          const rows = clientId === "14815"
            ? [{ icd10: "F33.1", type: "Primary", severity: "Low" }, { icd10: "F41.1", type: "Additional" }]
            : ${JSON.stringify(diagnoses)};
          if (clientId === "14840") rows.push({ icd10: "F99.99", type: "Additional" });
          (${selectSample.toString()})(input, { clientId, diagnoses: rows });
        });
        input.closest("label").after(button);
      };
      globalThis.smartCareOpenPanel();
    }, 500);
  })();`;
}

async function sandbox() {
  return {
    url: sandboxUrl.href,
    application: new URL("BasePages/Application.aspx", sandboxUrl).href,
    flags: [],
    source: await sandboxPanelSource(),
  };
}

async function startDemo({ headless = false, live = false, pinned = false, profile, fixtureOptions, fixture } = {}) {
  const cleanups = [];
  const mode = live ? await sandbox() : await simulation(cleanups, fixtureOptions, pinned, fixture);
  const environment = live ? "training" : pinned ? "correction-simulation" : "simulation";
  profile ??= join(homedir(), ".config", "psyrin", live ? "sandbox-chrome" : pinned ? "simulated-correction-chrome" : "simulated-chrome");
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const args = [
    `--user-data-dir=${profile}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", ...mode.flags, "about:blank",
  ];
  if (headless) args.unshift("--headless");
  const chrome = spawn(chromeExecutable(), args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const { send, events, closed } = connect(chrome);
  const done = closed.finally(() => {
    for (const cleanup of cleanups) cleanup();
  });
  // A startup error can reject both the current command and the browser's lifetime.
  done.catch(() => {});

  try {
    const { targetInfos } = await send("Target.getTargets");
    const page = targetInfos.find(target => target.type === "page" && target.url === "about:blank");
    if (!page) throw new Error("Chrome did not open the demo tab.");
    const { sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const tab = (method, params) => send(method, params, sessionId);

    if (mode.prepare) await mode.prepare(tab, events, sessionId);
    if (!live && !fixture) {
      // Each simulated launcher starts a new fixture, with no documents to which an old checkpoint could refer.
      await tab("Storage.clearDataForOrigin", { origin: new URL(mode.url).origin, storageTypes: "local_storage" });
    }
    const queue = createFilingQueue(profile, environment, mode.application);
    await attachFilingQueue(tab, events, sessionId, mode.application, queue, mode.source);
    const { errorText } = await tab("Page.navigate", { url: mode.url });
    if (errorText) throw new Error(errorText);
    return { tab, done, fixture: mode.fixture, close: () => send("Browser.close").catch(() => {}) };
  } catch (error) {
    chrome.kill();
    await done.catch(() => {});
    if (error.code === "ENOENT") throw new Error("Google Chrome was not found. Set CHROME_PATH to the Chrome executable.");
    throw error;
  }
}

if (require.main === module) {
  const pinned = process.argv.includes("--simulate-corrections");
  const live = !pinned && !process.argv.includes("--simulate");
  startDemo({ live, pinned }).then(async demo => {
    process.once("SIGINT", demo.close);
    process.once("SIGTERM", demo.close);
    console.log(live
      ? "Sign in to the SmartCare sandbox and open a training chart. Close the window to exit."
      : "SmartCare demo is open in Chrome. Close the demo window to exit.");
    await demo.done;
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { startDemo, sandboxPanelSource };
