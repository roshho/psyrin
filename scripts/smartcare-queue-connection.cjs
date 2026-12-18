const { randomUUID } = require("node:crypto");

// This runs before page scripts. The binding and reply function stay in the launcher's lexical scope.
function browserQueue(bindingName, origin, path) {
  const send = globalThis[bindingName];
  delete globalThis[bindingName];
  const onPage = () => window === top && location.origin === origin && location.pathname === path;
  if (!onPage()) return;
  const pending = new Map();
  let nextId = 0;

  function chart() {
    if (!onPage()) return;
    const clientId = String(globalThis.ClientID ?? "");
    const operator = String(globalThis.ApplicationLoggedInUserID ?? "");
    const historyId = String(globalThis.CurrentHistoryId ?? "");
    const bannerTab = String(globalThis.globalBannerTabIndex ?? "");
    const timestamp = document.querySelector("#BrowserWindowTimeStamp")?.value;
    const history = document.querySelector("#ctl00_hiddenFieldHistoryXML")?.value;
    const name = globalThis.CurrentClientName;
    if (![clientId, operator, historyId].every(id => /^[1-9]\d*$/.test(id)) || !/^\d+$/.test(bannerTab) ||
        !timestamp || typeof name !== "string" || !name.trim()) return;
    return { clientId, operator, key: JSON.stringify([location.href, clientId, operator, historyId, bannerTab, timestamp, history, name]) };
  }

  return {
    onPage,
    chart,
    request(command) {
      return new Promise((resolve, reject) => {
        if (!onPage() || typeof send !== "function") {
          reject(new Error("The launcher queue connection is unavailable."));
          return;
        }
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        send(JSON.stringify({ id, ...command }));
      });
    },
    reply(id, error, value) {
      const request = pending.get(id);
      pending.delete(id);
      if (error) request?.reject(new Error(error));
      else request?.resolve(value);
    },
  };
}

async function attachFilingQueue(tab, events, sessionId, application, queue, panelSource) {
  const suffix = randomUUID().replaceAll("-", "");
  const bindingName = `psyrinQueueSend_${suffix}`;
  const connection = `psyrinQueue_${suffix}`;
  const { origin, pathname } = new URL(application);
  const { frameTree } = await tab("Page.getFrameTree");
  const mainFrame = frameTree.frame.id;
  const contexts = new Map();
  const attempts = new Map();
  events.on("Runtime.executionContextCreated", ({ context }, session) => {
    if (session === sessionId && context.auxData?.isDefault && context.auxData.frameId === mainFrame) {
      contexts.set(context.id, context.uniqueId);
    }
  });
  events.on("Runtime.executionContextDestroyed", ({ executionContextId }, session) => {
    if (session === sessionId) contexts.delete(executionContextId);
  });
  events.on("Runtime.executionContextsCleared", (_params, session) => {
    if (session === sessionId) contexts.clear();
  });
  events.on("Runtime.bindingCalled", ({ name, payload, executionContextId }, session) => {
    const context = contexts.get(executionContextId);
    if (session === sessionId && name === bindingName && context) {
      dispatch(payload, context).catch(() => {});
    }
  });
  await tab("Page.enable");
  await tab("Runtime.enable");
  await tab("Runtime.addBinding", { name: bindingName });
  await tab("Page.addScriptToEvaluateOnNewDocument", {
    source: `const ${connection} = (() => {
      const launcherQueue = (${browserQueue})(${JSON.stringify(bindingName)}, ${JSON.stringify(origin)}, ${JSON.stringify(pathname)});
      if (launcherQueue) { ${panelSource}\n }
      return launcherQueue;
    })();`,
  });

  async function evaluate(expression, uniqueContextId) {
    const { result, exceptionDetails } = await tab("Runtime.evaluate", { expression, uniqueContextId, returnByValue: true });
    if (exceptionDetails) throw new Error("The launcher queue connection is unavailable.");
    return result.value;
  }

  async function dispatch(payload, context) {
    const message = JSON.parse(payload);
    const { id, action } = message;
    if (!Number.isSafeInteger(id) || id < 1) return;
    let value;
    let error;
    try {
      if (action === "finish") {
        if (attempts.get(message.attemptId) !== context || !await evaluate(`${connection}?.onPage()`, context)) return;
        value = queue.finish(message.attemptId, message.result);
        attempts.delete(message.attemptId);
      } else {
        const chart = await evaluate(`${connection}?.chart()`, context);
        if (!chart || chart.key !== message.chartKey) {
          error = "The SmartCare chart or operator changed. Review the current chart.";
        } else if (action === "list" || action === "batchResults") {
          const liveContexts = new Set(contexts.values());
          const interruptionFor = attempt => {
            const originalContext = attempts.get(attempt.id);
            if (!attempt.result && originalContext && !liveContexts.has(originalContext)) {
              return "The original SmartCare page is gone. Restart the launcher, then review Documents and Unsaved Changes before retrying.";
            }
          };
          const batches = queue.listBatches(chart, interruptionFor);
          value = action === "batchResults" ? batches : {
            entries: queue.list(chart).map(entry => ({
              ...entry,
              attempts: entry.attempts.map(attempt => ({ ...attempt, interruption: interruptionFor(attempt) })),
            })),
            batches,
          };
        } else if (action === "add") {
          value = queue.add(chart, message.source, message.json, message.diagnoses);
        } else if (action === "addBatch") {
          value = queue.addBatch(chart, message.source, message.clients);
        } else if (action === "begin") {
          value = queue.begin(chart, message.entryId, message.filingAction, message.inputVersion, message.amendment);
          error = value.error;
          if (value.attempt) attempts.set(value.attempt.id, context);
        } else if (action === "archive") {
          value = queue.archive(chart, message.entryId);
          error = value.error;
        } else if (action === "archiveBatch") {
          error = queue.archiveBatch(chart, message.batchId).error;
        }
      }
    } catch {
      error = "The launcher could not save or read the local filing queue.";
    }
    await evaluate(`${connection}?.reply(${id}, ${JSON.stringify(error ?? null)}, ${JSON.stringify(value ?? null)})`, context);
  }
}

module.exports = { attachFilingQueue };
