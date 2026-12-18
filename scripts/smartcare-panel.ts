declare var smartCareOpenPanel: () => void;
declare const launcherQueue: SmartCarePanelQueue | undefined;
declare const sandboxQueuePanel: boolean | undefined;

type SmartCareQueueChart = { clientId: string; key: string };
type SmartCareQueueResult = SmartCareFilingResult & SmartCareQueueEvidence;
type SmartCareQueueAttempt = { id: string; inputVersion: number; result?: SmartCareQueueResult; interruption?: string };
type SmartCareQueueEntry = {
  id: string;
  clientId: string;
  archivedAt?: string;
  inputs: { version: number; source: string; json: string; diagnoses: SmartCareFilingInput["diagnoses"] }[];
  attempts: SmartCareQueueAttempt[];
};
type SmartCareAmendmentInput = Pick<SmartCareQueueEntry["inputs"][number], "source" | "json" | "diagnoses"> & {
  targetAttemptId: string;
};
type SmartCarePanelQueue = {
  chart(): SmartCareQueueChart | undefined;
  request(command: { action: "list"; chartKey: string }): Promise<SmartCareQueueEntry[]>;
  request(command: {
    action: "add"; chartKey: string; source: string; json: string; diagnoses: SmartCareFilingInput["diagnoses"];
  }): Promise<SmartCareQueueEntry>;
  request(command: {
    action: "begin"; chartKey: string; entryId: string; filingAction: "file" | "retry" | "refile"; inputVersion: number;
    amendment?: SmartCareAmendmentInput;
  }): Promise<{ attempt: SmartCareQueueAttempt; entry: SmartCareQueueEntry; json: string; target?: SmartCareQueueTarget }>;
  request(command: { action: "archive"; chartKey: string; entryId: string }): Promise<SmartCareQueueEntry>;
  request(command: { action: "finish"; attemptId: string; result: SmartCareQueueResult }): Promise<void>;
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
        #queue-diagnoses, #queue-amendment-rows { margin: 2px 0; padding-left: 22px; }
        #queue-diagnoses li, #queue-amendment-rows li { display: list-item; }
        #queue-refile-confirmation { padding: 10px; background: #edf4f7; border-radius: 8px; }
        #queue-message { color: #704407; }
        #queue-actions { display: flex; gap: 8px; }
        #queue-history pre { white-space: pre-wrap; overflow-wrap: anywhere; }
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
            <p id="queue-outcome-input" hidden></p>
            <label id="queue-input-label" hidden>Diagnosis input <select id="queue-input"></select></label>
            <ol id="queue-diagnoses" aria-label="Requested diagnoses"></ol>
            <p id="queue-document-state"></p>
            <p id="queue-evidence"></p>
            <p id="queue-reason"></p>
            <details id="queue-history" hidden><summary>Filing history</summary><div></div></details>
            <div id="queue-actions"><button id="queue-clear" type="button">Clear</button></div>
            <label class="check"><input id="queue-archive" type="checkbox"> Show archived requests</label>
            <label id="queue-amendment-label" hidden>Refile corrected JSON <input id="queue-amendment-file" type="file" accept=".json,application/json" disabled></label>
            <div id="queue-refile-confirmation" hidden>
              <p id="queue-amendment-target"></p>
              <ol id="queue-amendment-rows" aria-label="Corrected diagnoses"></ol>
              <button id="queue-refile-confirm" type="button">Confirm refile</button>
              <button id="queue-refile-cancel" type="button">Cancel</button>
            </div>
            <p id="queue-message" role="status"></p>
          </div>
          <label class="check"><input id="chart-reviewed" type="checkbox" required>
            <span id="chart-review-label">I checked this chart and reviewed any Flag Alert.</span>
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
    const reviewLabel = panel.querySelector<HTMLElement>("#chart-review-label")!;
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
    const queueOutcomeInput = panel.querySelector<HTMLElement>("#queue-outcome-input")!;
    const queueInput = panel.querySelector<HTMLSelectElement>("#queue-input")!;
    const queueInputLabel = panel.querySelector<HTMLElement>("#queue-input-label")!;
    const queueDiagnoses = panel.querySelector<HTMLOListElement>("#queue-diagnoses")!;
    const queueDocumentState = panel.querySelector<HTMLElement>("#queue-document-state")!;
    const queueEvidence = panel.querySelector<HTMLElement>("#queue-evidence")!;
    const queueReason = panel.querySelector<HTMLElement>("#queue-reason")!;
    const queueMessage = panel.querySelector<HTMLElement>("#queue-message")!;
    const queueClear = panel.querySelector<HTMLButtonElement>("#queue-clear")!;
    const queueArchive = panel.querySelector<HTMLInputElement>("#queue-archive")!;
    const queueHistory = panel.querySelector<HTMLDetailsElement>("#queue-history")!;
    const historyContents = queueHistory.querySelector("div")!;
    const amendmentFile = panel.querySelector<HTMLInputElement>("#queue-amendment-file")!;
    const amendmentLabel = panel.querySelector<HTMLElement>("#queue-amendment-label")!;
    const refileConfirmation = panel.querySelector<HTMLElement>("#queue-refile-confirmation")!;
    const amendmentTarget = panel.querySelector<HTMLElement>("#queue-amendment-target")!;
    const amendmentRows = panel.querySelector<HTMLOListElement>("#queue-amendment-rows")!;
    const confirmRefile = panel.querySelector<HTMLButtonElement>("#queue-refile-confirm")!;
    const cancelRefile = panel.querySelector<HTMLButtonElement>("#queue-refile-cancel")!;

    let running = false;
    let chartKey = "";
    let recoveryKey = "";
    let pendingReviewId: string | undefined;
    let queueChartKey = "";
    let entries: SmartCareQueueEntry[] = [];
    let loadingQueue = false;
    let updatingQueue = false;
    let queueGeneration = 0;
    let proposedAmendment: SmartCareAmendmentInput | undefined;
    if (queue) {
      file.required = false;
      queuePanel.hidden = false;
      renderQueue();
    }

    function selectedEntry() {
      return entries.find(entry => entry.id === queueEntry.value);
    }

    function renderQueue(selected = queueEntry.value) {
      const options = entries.filter(entry => Boolean(entry.archivedAt) === queueArchive.checked).map(entry => {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = `Client ${entry.clientId} · ${entry.inputs[0].source} · ${attemptLabel(entry.attempts.at(-1))}`;
        return option;
      });
      if (!options.length) {
        const option = document.createElement("option");
        option.textContent = loadingQueue ? "Loading…" : queueArchive.checked ? "No archived requests" : "No queued requests";
        options.push(option);
      }
      queueEntry.replaceChildren(...options);
      if (options.some(option => option.value === selected)) queueEntry.value = selected;
      renderSelection();
    }

    function renderSelection() {
      resetAmendment();
      const entry = selectedEntry();
      const attempt = entry?.attempts.at(-1);
      const inputVersion = attempt?.inputVersion ?? 1;
      queueInput.replaceChildren(...(entry?.inputs ?? []).map(input => {
        const option = document.createElement("option");
        option.value = String(input.version);
        option.textContent = inputTitle(input);
        return option;
      }));
      queueInput.value = String(inputVersion);
      queueInputLabel.hidden = (entry?.inputs.length ?? 0) < 2;
      renderDiagnoses();
      const result = attempt?.result;
      queueStatus.textContent = entry ? attemptLabel(attempt) : "";
      const outcomeInput = attempt && entry?.inputs.find(input => input.version === attempt.inputVersion);
      queueOutcomeInput.hidden = !outcomeInput || queueInputLabel.hidden;
      queueOutcomeInput.textContent = outcomeInput ? `Latest attempt used ${inputTitle(outcomeInput)}` : "";
      const evidence = result && filingEvidence(result);
      const observed = entry?.attempts.flatMap(attempt => {
        const evidence = attempt.result && filingEvidence(attempt.result);
        return evidence?.state ? [evidence.state] : [];
      }).at(-1);
      queueDocumentState.textContent = observed ? `Last observed SmartCare document state · ${observed}` : "";
      const verified = entry && lastVerified(entry);
      const priorRecord = verified && !evidence?.documentIds
        ? `Previously verified document ${verified.result.documentId}` : "";
      queueEvidence.textContent = [evidence?.records, priorRecord].filter(Boolean).join(" · ");
      queueReason.textContent = evidence?.reason ?? attempt?.interruption ?? "";
      queueHistory.hidden = !entry;
      historyContents.replaceChildren(...(entry?.inputs ?? []).map(input => {
        const details = document.createElement("details");
        const title = document.createElement("summary");
        const json = document.createElement("pre");
        title.textContent = inputTitle(input);
        json.textContent = input.json;
        const outcomes = entry!.attempts.filter(attempt => attempt.inputVersion === input.version).map(attempt => {
          const outcome = document.createElement("p");
          const evidence = attempt.result && filingEvidence(attempt.result);
          outcome.textContent = [attemptLabel(attempt), evidence?.records, evidence?.state, evidence?.reason ?? attempt.interruption]
            .filter(Boolean).join(" · ");
          return outcome;
        });
        details.append(title, json, ...outcomes);
        return details;
      }));
    }

    function renderDiagnoses() {
      const input = selectedEntry()?.inputs.find(input => String(input.version) === queueInput.value);
      fillDiagnoses(queueDiagnoses, input?.diagnoses ?? []);
    }

    function resetAmendment() {
      proposedAmendment = undefined;
      amendmentFile.value = "";
      amendmentRows.replaceChildren();
      amendmentTarget.textContent = "";
      refileConfirmation.hidden = true;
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
      let assignment = false;
      if (trainingLauncher) {
        scope = currentQueueChart?.key;
        next = scope ?? "";
      } else if (/^[1-9]\d*$/.test(id)) {
        try {
          const run = startSmartCareRun("check_chart");
          const verified = run.filingScope(id);
          next = run.chartConfirmation(id);
          scope = verified;
          assignment = run.assignment;
        } catch (error) {
          if (error instanceof SmartCareContextError) scopeMessage = error.message;
        }
      }
      reviewLabel.textContent = assignment
        ? "I checked this chart, any Flag Alert, and Unsaved Changes in SmartCare."
        : "I checked this chart and reviewed any Flag Alert.";
      if (next !== chartKey) {
        invalidateConfirmation();
        chartKey = next;
      }
      const nextQueueKey = scope && currentQueueChart ? currentQueueChart.key : "";
      if (queue && nextQueueKey !== queueChartKey) {
        invalidateConfirmation();
        queueChartKey = nextQueueKey;
        entries = [];
        queueArchive.checked = false;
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
      const ready = Boolean(scope) && !running && !updatingQueue;
      for (const input of [file, reviewed, discardConfirmed]) input.disabled = !ready;
      if (queue) {
        const entry = selectedEntry();
        const latest = entry?.attempts.at(-1)?.result;
        const nextPending = !entry?.archivedAt && latest?.status === "recovery_required" ? latest.pendingReviewId : undefined;
        if (pendingReviewId !== nextPending) discardConfirmed.checked = false;
        pendingReviewId = nextPending;
        discardInstructions.textContent = pendingReviewId
          ? `Review Unsaved Changes item ${pendingReviewId} against the requested rows in Filing history. Confirm its discard only if you verified that it belongs to this filing and discarded it in SmartCare.`
          : "";
        const active = entries.some(item => item.attempts.some(attempt => !attempt.result));
        const canRefile = trainingLauncher && Boolean(entry && !entry.archivedAt && lastVerified(entry));
        amendmentLabel.hidden = !canRefile;
        amendmentFile.disabled = !ready || !canRefile || active || loadingQueue;
        confirmRefile.disabled = amendmentFile.disabled || !proposedAmendment || !reviewed.checked;
        cancelRefile.disabled = !ready;
        file.disabled ||= !queueChartKey || loadingQueue || updatingQueue;
        queueEntry.disabled = running || updatingQueue || loadingQueue || !entry;
        queueInput.disabled = running || updatingQueue;
        queueArchive.disabled = !ready || loadingQueue;
        queueClear.disabled = !ready || !entry || Boolean(entry.archivedAt) || Boolean(entry.attempts.some(attempt => !attempt.result));
        queueClear.hidden = Boolean(entry?.archivedAt);
        submit.textContent = entry?.attempts.length ? "Retry" : "File unsigned draft";
        submit.hidden = Boolean(entry?.archivedAt);
        submit.disabled = !(ready && queueChartKey && entry && !entry.archivedAt && !active && !proposedAmendment && reviewed.checked);
      } else {
        submit.disabled = !(ready && file.files?.length && reviewed.checked);
      }
      recovery.hidden = !pendingReviewId;
      close.disabled = running || updatingQueue;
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
      queueArchive.addEventListener("change", () => {
        invalidateConfirmation();
        renderQueue();
      });
      queueClear.addEventListener("click", async () => {
        updateChart();
        const entry = selectedEntry();
        if (queueClear.disabled || !entry) return;
        const key = queueChartKey;
        const generation = queueGeneration;
        updatingQueue = true;
        invalidateConfirmation();
        updateChart();
        queueMessage.textContent = "";
        try {
          const archived = await queue.request({ action: "archive", chartKey: key, entryId: entry.id });
          if (generation === queueGeneration) {
            entries = entries.map(item => item.id === archived.id ? archived : item);
            renderQueue();
          }
        } catch (error) {
          if (generation === queueGeneration) queueMessage.textContent = (error as Error).message;
        } finally {
          updatingQueue = false;
          updateChart();
        }
      });
      queueEntry.addEventListener("change", () => {
        invalidateConfirmation();
        renderSelection();
      });
      queueInput.addEventListener("change", () => {
        invalidateConfirmation();
        renderDiagnoses();
      });
      amendmentFile.addEventListener("change", async () => {
        const selected = amendmentFile.files?.[0];
        const entry = selectedEntry();
        const verified = entry && lastVerified(entry);
        if (!selected || !updateChart() || amendmentFile.disabled || !entry || !verified) return;
        resetAmendment();
        const generation = queueGeneration;
        const stillCurrent = () => generation === queueGeneration && queue.chart()?.key === queueChartKey &&
          selectedEntry()?.id === entry.id;
        updatingQueue = true;
        invalidateConfirmation();
        updateChart();
        queueMessage.textContent = "";
        try {
          const input = await readQueueInput(selected, entry.clientId);
          if (!stillCurrent()) return;
          proposedAmendment = { ...input, targetAttemptId: verified.id };
          amendmentTarget.textContent = `Refile ${selected.name} to document ${verified.result.documentId} for client ${entry.clientId}.`;
          fillDiagnoses(amendmentRows, input.diagnoses);
          refileConfirmation.hidden = false;
        } catch (error) {
          if (stillCurrent()) queueMessage.textContent = (error as Error).message;
        } finally {
          updatingQueue = false;
          updateChart();
        }
      });
      cancelRefile.addEventListener("click", () => {
        resetAmendment();
        invalidateConfirmation();
        updateChart();
      });
      confirmRefile.addEventListener("click", () => void runFiling("refile"));
      file.addEventListener("change", async () => {
        const selected = file.files?.[0];
        const clientId = updateChart();
        if (!selected || !clientId || file.disabled) return;
        const key = queueChartKey;
        const generation = queueGeneration;
        const stillCurrent = () => generation === queueGeneration && queue.chart()?.key === key;
        file.value = "";
        updatingQueue = true;
        invalidateConfirmation();
        updateChart();
        queueMessage.textContent = "";
        try {
          const input = await readQueueInput(selected, clientId);
          if (!stillCurrent()) return;
          const entry = await queue.request({ action: "add", chartKey: key, ...input });
          if (stillCurrent()) {
            entries = [...entries, entry];
            queueArchive.checked = false;
            renderQueue(entry.id);
            invalidateConfirmation();
          }
        } catch (error) {
          if (stillCurrent()) queueMessage.textContent = (error as Error).message;
        } finally {
          updatingQueue = false;
          updateChart();
        }
      });
    }
    progress.addEventListener("cancel", event => event.preventDefault());
    form.addEventListener("submit", event => {
      event.preventDefault();
      void runFiling("submit");
    });
    async function runFiling(action: "submit" | "refile") {
      const clientId = updateChart();
      const confirmedChart = chartKey;
      const selected = file.files?.[0];
      let entry = selectedEntry();
      const correction = action === "refile";
      const amendment = correction ? proposedAmendment : undefined;
      if (!clientId || (queue ? !entry : !selected) || (correction ? confirmRefile.disabled : submit.disabled)) return;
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
      let queueTarget: SmartCareQueueTarget | undefined;
      try {
        let input: Blob | undefined = selected;
        if (queue) {
          queueMessage.textContent = "";
          const started = await queue.request({
            action: "begin", chartKey: actionQueueKey, entryId: entry!.id,
            filingAction: correction ? "refile" : entry!.attempts.length ? "retry" : "file",
            inputVersion: Number(queueInput.value), amendment,
          });
          queueAttemptId = started.attempt.id;
          queueTarget = started.target;
          if (!stillCurrent()) throw new Error("The chart changed before the filing runner could start.");
          entry = started.entry;
          entries = entries.map(item => item.id === entry!.id ? started.entry : item);
          renderQueue(entry.id);
          input = new Blob([started.json]);
        }
        progressClient.textContent = `Client ${clientId}`;
        progressPhase.textContent = `${phaseNames.preflight}…`;
        progress.showModal();
        const result = await globalThis.smartCareFile(input, {
          confirmedChart,
          reviewedAssignmentPending: true,
          confirmedDiscardedPendingId,
          queueFiling: Boolean(queue),
          queueTarget,
          queueCorrection: correction,
          queueChartKey: queue ? actionQueueKey : undefined,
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

      async function finishQueueAttempt(result: SmartCareQueueResult) {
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
            queueMessage.textContent = "The filing result is shown here. The launcher could not save it to the local filing queue. Restart the launcher, review the chart, and use Retry to check the filing.";
          }
        }
      }
    }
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

  function inputTitle(input: SmartCareQueueEntry["inputs"][number]) {
    return `${input.version === 1 ? "Original" : `Amendment ${input.version - 1}`} · ${input.source}`;
  }

  async function readQueueInput(file: File, clientId: string) {
    const json = await file.text();
    const input = await smartCareParseFiling({ file: new Blob([json]) });
    if ("status" in input) throw new Error(input.reason);
    if (input.clientId !== clientId) throw new Error("The JSON client ID does not match the open chart.");
    return { source: file.name, json, diagnoses: input.diagnoses };
  }

  function lastVerified(entry: SmartCareQueueEntry) {
    return entry.attempts.filter((attempt): attempt is SmartCareQueueAttempt & {
      result: Extract<SmartCareFilingResult, { status: "filed" | "already_filed" }>;
    } => attempt.result?.status === "filed" || attempt.result?.status === "already_filed").at(-1);
  }

  function fillDiagnoses(list: HTMLOListElement, diagnoses: SmartCareFilingInput["diagnoses"]) {
    list.replaceChildren(...diagnoses.map(row => {
      const item = document.createElement("li");
      item.textContent = [row.icd10, row.type, row.severity].filter(Boolean).join(" · ");
      return item;
    }));
  }

  function attemptLabel(attempt?: SmartCareQueueAttempt) {
    if (!attempt) return "Queued";
    if (attempt.interruption) return "Recovery required";
    if (attempt.result?.filedJsonConflict) return "Conflict with filed JSON";
    switch (attempt.result?.status) {
      case undefined: return "Filing";
      case "filed": return "Filed";
      case "already_filed": return "Already filed";
      case "draft_conflict":
      case "filing_blocked": return "Conflict";
      case "recovery_required":
      case "wrong_client":
      case "session_unavailable": return "Recovery required";
      default: return "Failed";
    }
  }

  function filingEvidence(result: SmartCareQueueResult) {
    const ids = ("documentIds" in result ? result.documentIds.join(", ") :
      "documentId" in result ? result.documentId : "matchingDocumentId" in result ? result.matchingDocumentId : "")
      || result.observedDocument?.id;
    const pending = new Set(result.pendingItemIds ?? []);
    if ("pendingReviewId" in result && result.pendingReviewId) pending.add(result.pendingReviewId);
    const verified = result.status === "filed" || result.status === "already_filed";
    const needsReview = ["recovery_required", "session_unavailable", "wrong_client", "draft_conflict", "filing_blocked"].includes(result.status);
    const reason = "reason" in result ? result.reason : undefined;
    const review = needsReview && !reason?.includes("Review Documents and Unsaved Changes")
      ? "Review Documents and Unsaved Changes before trying again." : "";
    const reviewPending = needsReview && pending.size
      ? `Open ${pending.size === 1 ? "the listed item" : "each listed item"} still present in Unsaved Changes and compare its ordered diagnoses with the stored JSON. Ask the clinician to resolve any edits you cannot verify before retrying.` : "";
    return {
      state: result.observedDocument?.status ?? (verified ? "In Progress" : undefined),
      documentIds: ids,
      records: [ids && `Document ${ids}`, ...[...pending].map(id => `Unsaved Changes item ${id}`)].filter(Boolean).join(" · "),
      reason: [reason, review, reviewPending].filter(Boolean).join(" "),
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
