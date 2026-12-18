declare var smartCareOpenPanel: () => void;
declare const launcherQueue: SmartCarePanelQueue | undefined;
declare const sandboxQueuePanel: boolean | undefined;

type SmartCareQueueChart = { clientId: string; key: string };
type SmartCareQueueAttempt = { id: string; inputVersion: number; result?: SmartCareFilingResult };
type SmartCareQueueEntry = {
  id: string;
  clientId: string;
  inputs: { version: number; source: string; diagnoses: SmartCareFilingInput["diagnoses"] }[];
  attempts: SmartCareQueueAttempt[];
};
type SmartCarePanelQueue = {
  chart(): SmartCareQueueChart | undefined;
  request(command: { action: "list"; chartKey: string }): Promise<SmartCareQueueEntry[]>;
  request(command: {
    action: "add"; chartKey: string; source: string; json: string; diagnoses: SmartCareFilingInput["diagnoses"];
  }): Promise<SmartCareQueueEntry>;
  request(command: { action: "begin"; chartKey: string; entryId: string }): Promise<{ attempt: SmartCareQueueAttempt; json: string }>;
  request(command: { action: "finish"; attemptId: string; result: SmartCareFilingResult }): Promise<void>;
};

(() => {
  const queue = typeof launcherQueue === "undefined" ? undefined : launcherQueue;
  const trainingLauncher = typeof sandboxQueuePanel !== "undefined" && sandboxQueuePanel;
  const panelId = "psyrin-smartcare-panel";
  const phaseNames: Record<SmartCarePhase, string> = {
    preflight: "Check input and catalog",
    check_chart: "Check chart and pending work",
    recovery: "Check or restore interrupted filing",
    stage: "Stage diagnosis rows",
    save: "Save and validate",
    verify: "Verify saved draft",
  };

  globalThis.smartCareOpenPanel = () => {
    const existing = document.getElementById(panelId);
    if (existing) {
      existing.shadowRoot?.querySelector("input")?.focus();
      return;
    }

    const host = document.createElement("div");
    host.id = panelId;
    const panel = host.attachShadow({ mode: "open" });
    const layout = new DOMParser().parseFromString(`<body>
      <style>
        :host {
          all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 10000;
          width: min(390px, calc(100vw - 32px)); font: 14px/1.45 system-ui, sans-serif;
          color: #162c3b; color-scheme: light;
        }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        section {
          max-height: calc(100vh - 32px); overflow: auto; background: #fff;
          border: 1px solid #c8d6de; border-radius: 14px; box-shadow: 0 10px 34px #152a3e33;
        }
        header {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 13px 16px; background: #143445; color: #fff;
        }
        h2 { font-size: 16px; line-height: 1.3; margin: 0; }
        p { margin: 0; overflow-wrap: anywhere; }
        form { padding: 16px; display: grid; gap: 12px; }
        #chart, #timing-summary { font-weight: 650; }
        input, button { font: inherit; }
        input[type=file] { display: block; width: 100%; margin-top: 4px; }
        .check { display: flex; align-items: baseline; gap: 7px; }
        .check input { margin: 0; }
        button { padding: 6px 10px; border: 0; border-radius: 6px; cursor: pointer; }
        button:focus-visible, input:focus-visible, summary:focus-visible { outline: 2px solid #008789; outline-offset: 2px; }
        button[disabled] { opacity: .56; cursor: default; }
        #close-panel { color: #fff; background: transparent; }
        button[type=submit] { justify-self: start; padding: 8px 14px; color: #fff; background: #076c70; font-weight: 650; }
        #run-status, #recovery { display: grid; gap: 8px; padding: 10px 12px; border-radius: 8px; background: #edf4f7; }
        #recovery { background: #fff2db; }
        #filing-queue { display: grid; gap: 6px; }
        #queue-entry { display: block; width: 100%; font: inherit; }
        #queue-status { font-weight: 650; }
        #queue-diagnoses { margin: 2px 0; padding-left: 22px; }
        #queue-diagnoses li { display: list-item; }
        #queue-message { color: #704407; }
        dialog {
          width: min(440px, calc(100vw - 32px)); padding: 24px;
          border: 1px solid #c8d6de; border-radius: 14px; background: #fff; color: inherit;
        }
        dialog::backdrop { background: #142b3bcc; }
        dialog p { margin-top: 10px; }
        #filing-phase { font-weight: 650; }
        #checkpoint-changes ul { list-style: disc; padding-left: 20px; }
        #checkpoint-changes li { display: list-item; overflow-wrap: anywhere; }
        details { border-top: 1px solid #dbe5ea; padding-top: 9px; }
        summary { cursor: pointer; font-weight: 650; }
        ul { list-style: none; padding: 0; margin: 7px 0 0; }
        li { display: flex; gap: 12px; justify-content: space-between; padding: 3px 0; }
        li span:first-child { overflow-wrap: anywhere; }
        li span:last-child { flex: none; font-variant-numeric: tabular-nums; }
        small { color: #425d6a; }
      </style>
      <section aria-labelledby="panel-title">
        <header>
          <h2 id="panel-title">SmartCare diagnosis filing</h2>
          <button id="close-panel" type="button">Close</button>
        </header>
        <form>
          <p id="chart"></p>
          <label>Diagnosis JSON <input type="file" accept=".json,application/json" required></label>
          <div id="filing-queue" hidden>
            <label>Filing queue <select id="queue-entry"></select></label>
            <p id="queue-status" role="status"></p>
            <ol id="queue-diagnoses" aria-label="Requested diagnoses"></ol>
            <p id="queue-document-state"></p>
            <p id="queue-evidence"></p>
            <p id="queue-reason"></p>
            <p id="queue-message" role="status"></p>
          </div>
          <label class="check"><input id="chart-reviewed" type="checkbox" required>
            <span>I checked this chart and reviewed any Flag Alert.</span>
          </label>
          <div id="recovery" hidden>
            <p id="recovery-instructions"></p>
            <label class="check"><input id="discard-confirmed" type="checkbox">
              <span>I verified and discarded that pending item in SmartCare.</span>
            </label>
          </div>
          <button type="submit">File unsigned draft</button>
          <p id="run-status" role="status" tabindex="-1" hidden></p>
          <details id="checkpoint-changes" hidden>
            <summary>Diagnosis changes since the previous attempt</summary>
            <ul></ul>
          </details>
          <div id="timing" hidden>
            <p id="timing-summary"></p>
            <small>Measured from filing invocation through its result.</small>
            <ul id="phase-timing" aria-label="Time by filing phase"></ul>
          </div>
          <details id="request-timing" hidden>
            <summary>HTTP requests by operation</summary>
            <ul id="requests"></ul>
          </details>
        </form>
      </section>
      <dialog aria-labelledby="filing-title" aria-describedby="filing-note">
        <h2 id="filing-title" tabindex="-1" autofocus>Filing unsigned draft</h2>
        <p id="filing-client"></p>
        <p id="filing-phase" role="status"></p>
        <p id="filing-note">Keep this tab open until filing reports a result.</p>
      </dialog>
    </body>`, "text/html");
    panel.append(...layout.body.childNodes);

    const form = panel.querySelector("form")!;
    const file = panel.querySelector<HTMLInputElement>('input[type="file"]')!;
    const reviewed = panel.querySelector<HTMLInputElement>("#chart-reviewed")!;
    const discardConfirmed = panel.querySelector<HTMLInputElement>("#discard-confirmed")!;
    const discardInstructions = panel.querySelector<HTMLElement>("#recovery-instructions")!;
    const recovery = panel.querySelector<HTMLElement>("#recovery")!;
    const close = panel.querySelector<HTMLButtonElement>("#close-panel")!;
    const submit = panel.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const chart = panel.querySelector<HTMLElement>("#chart")!;
    const status = panel.querySelector<HTMLElement>("#run-status")!;
    const progress = panel.querySelector("dialog")!;
    const progressClient = panel.querySelector<HTMLElement>("#filing-client")!;
    const progressPhase = panel.querySelector<HTMLElement>("#filing-phase")!;
    const checkpointChanges = panel.querySelector<HTMLDetailsElement>("#checkpoint-changes")!;
    const checkpointList = checkpointChanges.querySelector("ul")!;
    const timingPanel = panel.querySelector<HTMLElement>("#timing")!;
    const requestTiming = panel.querySelector<HTMLDetailsElement>("#request-timing")!;
    const timingSummary = panel.querySelector<HTMLElement>("#timing-summary")!;
    const phases = panel.querySelector<HTMLUListElement>("#phase-timing")!;
    const requests = panel.querySelector<HTMLUListElement>("#requests")!;
    const queuePanel = panel.querySelector<HTMLElement>("#filing-queue")!;
    const queueEntry = panel.querySelector<HTMLSelectElement>("#queue-entry")!;
    const queueStatus = panel.querySelector<HTMLElement>("#queue-status")!;
    const queueDiagnoses = panel.querySelector<HTMLOListElement>("#queue-diagnoses")!;
    const queueDocumentState = panel.querySelector<HTMLElement>("#queue-document-state")!;
    const queueEvidence = panel.querySelector<HTMLElement>("#queue-evidence")!;
    const queueReason = panel.querySelector<HTMLElement>("#queue-reason")!;
    const queueMessage = panel.querySelector<HTMLElement>("#queue-message")!;

    let running = false;
    let chartKey = "";
    let recoveryKey = "";
    let pendingReviewId: string | undefined;
    let queueChartKey = "";
    let entries: SmartCareQueueEntry[] = [];
    let loadingQueue = false;
    let addingInput = false;
    let queueGeneration = 0;
    if (queue) {
      file.required = false;
      queuePanel.hidden = false;
      renderQueue();
    }

    function selectedEntry() {
      return entries.find(entry => entry.id === queueEntry.value);
    }

    function renderQueue(selected = queueEntry.value) {
      const options = entries.map(entry => {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = `Client ${entry.clientId} · ${entry.inputs[0].source} · ${attemptLabel(entry.attempts.at(-1))}`;
        return option;
      });
      if (!options.length) {
        const option = document.createElement("option");
        option.textContent = loadingQueue ? "Loading…" : "No queued requests";
        options.push(option);
      }
      queueEntry.replaceChildren(...options);
      if (entries.some(entry => entry.id === selected)) queueEntry.value = selected;
      renderSelection();
    }

    function renderSelection() {
      const entry = selectedEntry();
      const attempt = entry?.attempts.at(-1);
      const input = entry?.inputs.find(input => input.version === (attempt?.inputVersion ?? 1));
      const result = attempt?.result;
      queueStatus.textContent = entry ? attemptLabel(attempt) : "";
      queueDiagnoses.replaceChildren(...(input?.diagnoses ?? []).map(row => {
        const item = document.createElement("li");
        item.textContent = [row.icd10, row.type, row.severity].filter(Boolean).join(" · ");
        return item;
      }));
      const evidence = result && filingEvidence(result);
      queueDocumentState.textContent = evidence?.state ? `SmartCare document state · ${evidence.state}` : "";
      queueEvidence.textContent = evidence?.records ?? "";
      queueReason.textContent = evidence?.reason ?? "";
    }

    async function refreshQueue(key: string, generation: number) {
      try {
        const listed = await queue!.request({ action: "list", chartKey: key });
        if (generation === queueGeneration && queue!.chart()?.key === key) entries = listed;
      } catch (error) {
        if (generation === queueGeneration) queueMessage.textContent = (error as Error).message;
      } finally {
        if (generation === queueGeneration) {
          loadingQueue = false;
          renderQueue();
          updateChart();
        }
      }
    }

    function showStatus(message: string) {
      status.textContent = message;
      status.hidden = false;
    }

    function invalidateConfirmation() {
      reviewed.checked = false;
      discardConfirmed.checked = false;
      submit.disabled = true;
    }

    function updateChart() {
      const context = smartCareContext();
      const currentQueueChart = queue?.chart();
      const id = trainingLauncher ? currentQueueChart?.clientId ?? "" : context.clientId;
      let scope: SmartCareFilingScope | string | undefined;
      let next = "";
      let scopeMessage = "Open a signed-in SmartCare training chart.";
      if (trainingLauncher) {
        scope = currentQueueChart?.key;
        next = scope ?? "";
      } else if (/^[1-9]\d*$/.test(id)) {
        try {
          const run = startSmartCareRun("check_chart");
          const verified = run.filingScope(id);
          next = run.chartConfirmation(id);
          scope = verified;
        } catch (error) {
          if (error instanceof SmartCareContextError) scopeMessage = error.message;
        }
      }
      if (next !== chartKey) {
        invalidateConfirmation();
        chartKey = next;
      }
      const nextQueueKey = scope && currentQueueChart ? currentQueueChart.key : "";
      if (queue && nextQueueKey !== queueChartKey) {
        invalidateConfirmation();
        queueChartKey = nextQueueKey;
        entries = [];
        queueMessage.textContent = "";
        status.hidden = timingPanel.hidden = requestTiming.hidden = checkpointChanges.hidden = true;
        if (progress.open) progress.close();
        loadingQueue = Boolean(nextQueueKey);
        const generation = ++queueGeneration;
        renderQueue();
        if (nextQueueKey) void refreshQueue(nextQueueKey, generation);
      }
      const nextRecovery = scope ? JSON.stringify([scope, context.timestamp]) : "";
      if (nextRecovery !== recoveryKey) {
        pendingReviewId = undefined;
        discardConfirmed.checked = false;
        recoveryKey = nextRecovery;
      }
      chart.textContent = scope ? `Current client ${id}` : scopeMessage;
      const ready = Boolean(scope) && !running && !addingInput;
      for (const input of [file, reviewed, discardConfirmed]) input.disabled = !ready;
      recovery.hidden = !pendingReviewId;
      if (queue) {
        const entry = selectedEntry();
        const active = entries.some(item => item.attempts.some(attempt => !attempt.result));
        file.disabled ||= !queueChartKey || loadingQueue || addingInput;
        queueEntry.disabled = running || loadingQueue || !entries.length;
        submit.disabled = !(ready && queueChartKey && entry && !entry.attempts.length && !active && reviewed.checked);
      } else {
        submit.disabled = !(ready && file.files?.length && reviewed.checked);
      }
      close.disabled = running || addingInput;
      return scope ? id : undefined;
    }

    form.addEventListener("change", updateChart);
    panel.addEventListener("focusin", updateChart);
    // SmartCare can switch away and back while the panel lacks focus, leaving the same chart key.
    panel.addEventListener("focusout", event => {
      if (!panel.contains((event as FocusEvent).relatedTarget as Node | null)) invalidateConfirmation();
    });
    const view = document.defaultView!;
    const outsidePanel = new view.AbortController();
    document.addEventListener("pointerdown", event => {
      if (!event.composedPath().includes(host)) invalidateConfirmation();
    }, { capture: true, signal: outsidePanel.signal });
    view.addEventListener("blur", invalidateConfirmation, { signal: outsidePanel.signal });
    const chartWatch = queue ? view.setInterval(updateChart, 150) : undefined;
    close.addEventListener("click", () => {
      outsidePanel.abort();
      if (chartWatch !== undefined) view.clearInterval(chartWatch);
      host.remove();
    });
    if (queue) {
      queueEntry.addEventListener("change", () => {
        invalidateConfirmation();
        renderSelection();
      });
      file.addEventListener("change", async () => {
        const selected = file.files?.[0];
        if (!selected || !updateChart() || !queueChartKey || addingInput || loadingQueue || running) return;
        const key = queueChartKey;
        const generation = queueGeneration;
        const stillCurrent = () => generation === queueGeneration && queue.chart()?.key === key;
        file.value = "";
        addingInput = true;
        invalidateConfirmation();
        updateChart();
        queueMessage.textContent = "";
        try {
          const json = await selected.text();
          const input = await smartCareParseFiling({ file: new Blob([json]) });
          if (!stillCurrent()) return;
          if ("status" in input) throw new Error(input.reason);
          if (input.clientId !== queue.chart()?.clientId) throw new Error("The JSON client ID does not match the open chart.");
          const entry = await queue.request({ action: "add", chartKey: key, source: selected.name, json, diagnoses: input.diagnoses });
          if (stillCurrent()) {
            entries = [...entries, entry];
            renderQueue(entry.id);
            invalidateConfirmation();
          }
        } catch (error) {
          if (stillCurrent()) queueMessage.textContent = (error as Error).message;
        } finally {
          addingInput = false;
          updateChart();
        }
      });
    }
    progress.addEventListener("cancel", event => event.preventDefault());
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const clientId = updateChart();
      const confirmedChart = chartKey;
      const selected = file.files?.[0];
      const entry = selectedEntry();
      if (!clientId || (queue ? !entry : !selected) || submit.disabled) return;
      const actionQueueKey = queueChartKey;
      const actionGeneration = queueGeneration;
      const stillCurrent = () => actionGeneration === queueGeneration && queue?.chart()?.key === actionQueueKey;
      const runRecoveryKey = recoveryKey;
      const confirmedDiscardedPendingId = discardConfirmed.checked ? pendingReviewId : undefined;
      running = true;
      status.hidden = true;
      checkpointChanges.hidden = true;
      timingPanel.hidden = true;
      requestTiming.hidden = true;
      requestTiming.open = false;
      updateChart();
      let queueAttemptId: string | undefined;
      try {
        let input: Blob | undefined = selected;
        if (queue) {
          queueMessage.textContent = "";
          const started = await queue.request({ action: "begin", chartKey: actionQueueKey, entryId: entry!.id });
          queueAttemptId = started.attempt.id;
          if (!stillCurrent()) throw new Error("The chart changed before the filing runner could start.");
          entry!.attempts.push(started.attempt);
          renderQueue(entry!.id);
          input = new Blob([started.json]);
        }
        progressClient.textContent = `Client ${clientId}`;
        progressPhase.textContent = `${phaseNames.preflight}…`;
        progress.showModal();
        const result = await globalThis.smartCareFile(input, {
          confirmedChart,
          confirmedDiscardedPendingId,
          queueFiling: Boolean(queue),
          onCheckpointWarning(_clientId, changes) {
            if (queue && !stillCurrent()) return;
            checkpointList.replaceChildren(...changes.map(change => {
              const item = document.createElement("li");
              item.textContent = change;
              return item;
            }));
            checkpointChanges.open = true;
            checkpointChanges.hidden = false;
          },
          onTiming(timing) {
            if (queue && !stillCurrent()) return;
            if (!timing.finished) {
              progressPhase.textContent = `${phaseNames[timing.phase]}…`;
              return;
            }
            const requestCount = timing.requests.reduce((count, request) => count + request.count, 0);
            timingSummary.textContent = `${duration(timing.elapsedMs)} total · ${requestCount} HTTP ${requestCount === 1 ? "request" : "requests"}`;
            fillTimings(phases, timing.phases.map(entry => [phaseNames[entry.phase], duration(entry.elapsedMs)]));
            fillTimings(requests, timing.requests.map(entry => [entry.operation, `${entry.count} · ${duration(entry.elapsedMs)}`]));
            timingPanel.hidden = false;
            requestTiming.hidden = requestCount === 0;
          },
        });
        if (queue && queueAttemptId) {
          await finishQueueAttempt(result);
          return;
        }
        updateChart();
        pendingReviewId = result.status === "recovery_required" && result.clientId === clientId && recoveryKey === runRecoveryKey
          ? result.pendingReviewId : undefined;
        discardInstructions.textContent = pendingReviewId
          ? `If pending item ${pendingReviewId} is still in Unsaved Changes, open it and check the chart and ordered diagnoses against the original JSON. Discard it only if you verify it belongs to this filing. After discarding, choose the corrected JSON and confirm here.`
          : "";
        if ("operation" in result && result.operation) {
          checkpointChanges.hidden = true;
          checkpointList.replaceChildren();
          showStatus(resultMessage(result));
        } else {
          showStatus(`Client ${clientId} · ${resultMessage(result)}`);
        }
      } catch (error) {
        const reason = "The filing runner stopped unexpectedly. Review Documents and Unsaved Changes before trying again.";
        if (queue && queueAttemptId) {
          await finishQueueAttempt({ status: "recovery_required", clientId, reason });
        } else if (queue) {
          if (stillCurrent()) queueMessage.textContent = (error as Error).message;
        } else {
          showStatus(reason);
        }
      } finally {
        if (progress.open) progress.close();
        discardConfirmed.checked = false;
        running = false;
        updateChart();
        if (queue) {
          invalidateConfirmation();
          if (stillCurrent()) queueEntry.focus();
        } else {
          status.focus();
        }
      }

      async function finishQueueAttempt(result: SmartCareFilingResult) {
        if (stillCurrent()) {
          const attempt = entry!.attempts.find(item => item.id === queueAttemptId);
          if (attempt) attempt.result = result;
          renderQueue(entry!.id);
        }
        try {
          await queue!.request({ action: "finish", attemptId: queueAttemptId!, result });
          if (!stillCurrent() && queueChartKey) await refreshQueue(queueChartKey, queueGeneration);
        } catch {
          if (stillCurrent()) {
            queueMessage.textContent = "The filing result is shown here. The launcher could not save it to the local filing queue.";
          }
        }
      }
    });
    document.body.append(host);
    updateChart();
    file.focus();
  };

  function fillTimings(list: HTMLUListElement, entries: [string, string][]) {
    list.replaceChildren(...entries.map(([label, value]) => {
      const row = document.createElement("li");
      const text = document.createElement("span");
      const number = document.createElement("span");
      text.textContent = label;
      number.textContent = value;
      row.append(text, number);
      return row;
    }));
  }

  function duration(ms: number) {
    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
  }

  function attemptLabel(attempt?: SmartCareQueueAttempt) {
    if (!attempt) return "Queued";
    switch (attempt.result?.status) {
      case undefined: return "Filing";
      case "filed": return "Filed";
      case "already_filed": return "Already filed";
      case "draft_conflict":
      case "filing_blocked": return "Conflict";
      case "recovery_required":
      case "session_unavailable": return "Recovery required";
      default: return "Failed";
    }
  }

  function filingEvidence(result: SmartCareFilingResult) {
    const ids = "documentIds" in result ? result.documentIds.join(", ") :
      "documentId" in result ? result.documentId : "matchingDocumentId" in result ? result.matchingDocumentId : "";
    const pending = new Set(result.pendingItemIds ?? []);
    if ("pendingReviewId" in result && result.pendingReviewId) pending.add(result.pendingReviewId);
    const verified = result.status === "filed" || result.status === "already_filed";
    return {
      state: verified ? "In Progress" : undefined,
      records: [ids && `Document ${ids}`, ...[...pending].map(id => `Unsaved Changes item ${id}`)].filter(Boolean).join(" · "),
      reason: "reason" in result ? result.reason : undefined,
    };
  }

  function resultMessage(result: SmartCareFilingResult) {
    if (result.status === "filed") return `Filed · document ${result.documentId} verified In Progress with the requested diagnosis rows.`;
    if (result.status === "already_filed") return `Already filed · document ${result.documentId} verified In Progress with the requested diagnosis rows.`;
    if ("operation" in result && result.operation) {
      return `${result.reason} ${result.operation} · ${result.phase}${result.runRef ? ` · ${result.runRef}` : ""}`;
    }
    const label = result.status.replaceAll("_", " ");
    const documentIds = "documentIds" in result ? result.documentIds.join(", ") :
      "documentId" in result ? result.documentId : "matchingDocumentId" in result ? result.matchingDocumentId : undefined;
    const code = "icd10" in result && result.icd10 ? ` · ${result.icd10}` : "";
    return `${label[0].toUpperCase()}${label.slice(1)}${documentIds ? ` · document ${documentIds}` : ""}${code}. ${"reason" in result ? result.reason : ""}`.trim();
  }

  if (typeof globalThis.smartCareFile === "function" && document.body) globalThis.smartCareOpenPanel();
})();
