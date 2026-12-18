declare var smartCareOpenPanel: () => void;
declare var getSmartCareBatchResults: (() => Promise<SmartCareBatchReport[]>) | undefined;
declare const launcherQueue: SmartCarePanelQueue | undefined;
declare const sandboxQueuePanel: boolean | undefined;

type SmartCareQueueChart = { clientId: string; key: string };
type SmartCareQueueResult = SmartCareFilingResult & SmartCareQueueEvidence;
type SmartCareAttemptStatus = {
  result?: Pick<SmartCareQueueResult, "status" | "filedJsonConflict"> & {
    reason?: string; icd10?: string; documentId?: string; documentStatus?: string;
  };
  interruption?: string;
};
type SmartCareBatchAttempt = SmartCareAttemptStatus & { inputVersion: number };
type SmartCareQueueAttempt = SmartCareBatchAttempt & { id: string; result?: SmartCareQueueResult };
type SmartCareQueueBatch = {
  id: string;
  source: string;
  clients: { clientId: string; archived: boolean; attempts: SmartCareBatchAttempt[] }[];
};
type SmartCareBatchReport = ReturnType<typeof toSmartCareBatchReport>;
type SmartCareQueueInput = { json: string; diagnoses: SmartCareFilingInput["diagnoses"] };
type SmartCareBatchClientInput = SmartCareQueueInput & { clientId: string };
type SmartCareQueueEntry = {
  id: string;
  clientId: string;
  archivedAt?: string;
  archivedAutomatically?: boolean;
  inputs: { version: number; source: string; json: string; diagnoses: SmartCareFilingInput["diagnoses"] }[];
  attempts: SmartCareQueueAttempt[];
};
type SmartCareAmendmentInput = Pick<SmartCareQueueEntry["inputs"][number], "source" | "json" | "diagnoses"> & {
  targetAttemptId: string;
};
type SmartCarePanelQueue = {
  chart(): SmartCareQueueChart | undefined;
  request(command: { action: "list"; chartKey: string }): Promise<{ entries: SmartCareQueueEntry[]; batches: SmartCareQueueBatch[] }>;
  request(command: { action: "batchResults"; chartKey: string }): Promise<SmartCareQueueBatch[]>;
  request(command: SmartCareQueueInput & { action: "add"; chartKey: string; source: string }): Promise<SmartCareQueueEntry>;
  request(command: {
    action: "addBatch"; chartKey: string; source: string; clients: SmartCareBatchClientInput[];
  }): Promise<string | null>;
  request(command: {
    action: "begin"; chartKey: string; entryId: string; filingAction: "file" | "retry" | "correct" | "refile"; inputVersion: number;
    amendment?: SmartCareAmendmentInput;
  }): Promise<{ attempt: SmartCareQueueAttempt; entry: SmartCareQueueEntry; json: string; target?: SmartCareQueueTarget }>;
  request(command: { action: "archive"; chartKey: string; entryId: string }): Promise<SmartCareQueueEntry>;
  request(command: { action: "archiveBatch"; chartKey: string; batchId: string }): Promise<void>;
  request(command: { action: "finish"; attemptId: string; result: SmartCareQueueResult }): Promise<SmartCareQueueEntry | null>;
};

function smartCareNextAction(status: SmartCareFilingResult["status"] | "queued" | "filing") {
  switch (status) {
    case "queued": return { action: "review_and_file", instruction: "Open and review this client's chart, then file the draft." };
    case "filing": return { action: "wait", instruction: "Wait for this filing to finish." };
    case "filed":
    case "already_filed": return { action: "none" };
    case "catalog_no_match":
    case "catalog_ambiguous":
      return { action: "correct_input", instruction: "Check the exact ICD-10 code in SmartCare's diagnosis search, then upload corrected JSON. No draft was opened for this attempt." };
    case "invalid_input": return { action: "correct_input", instruction: "Correct the reported field in the JSON and upload it again." };
    case "session_unavailable": return { action: "sign_in", instruction: "Sign in again and reopen this client's chart before retrying." };
    case "wrong_client": return { action: "open_chart", instruction: "Open the matching client in SmartCare and review the chart before retrying." };
    case "draft_conflict":
    case "filing_blocked":
    case "recovery_required": return { action: "review_chart", instruction: "Review Documents and Unsaved Changes before trying again." };
    default: return { action: "review_and_retry", instruction: "Review the stated cause and the current chart before retrying." };
  }
}

function smartCareAttemptOutcome(attempt?: SmartCareBatchAttempt) {
  const result = attempt?.result;
  const status = attempt?.interruption ? "recovery_required" : result?.status ?? (attempt ? "filing" : "queued");
  const filed = status === "filed" || status === "already_filed";
  const next = smartCareNextAction(status);
  return {
    status, filed, needsAttention: !["none", "review_and_file", "wait"].includes(next.action),
    nextAction: next.action, instruction: next.instruction, inputVersion: attempt?.inputVersion,
    reason: attempt?.interruption ?? result?.reason, icd10: result?.icd10,
    documentId: result?.documentId, documentStatus: result?.documentStatus ?? (filed ? "In Progress" : undefined),
  };
}

function toSmartCareBatchReport(batch: SmartCareQueueBatch) {
  return {
    batchId: batch.id,
    source: batch.source,
    cases: batch.clients.map(({ clientId, archived, attempts }) => {
      const outcomes = attempts.map(smartCareAttemptOutcome);
      const current = outcomes.at(-1) ?? smartCareAttemptOutcome();
      const failure = outcomes.filter(outcome => outcome.needsAttention).at(-1);
      let lastFailure;
      if (failure) {
        const code = failure.icd10 ? `ICD-10 ${failure.icd10}: ` : "";
        const reason = (failure.reason ?? failure.status.replaceAll("_", " ")).replace(/\s+/g, " ").trim();
        const summary = `${code}${reason}`;
        lastFailure = { ...failure, summary: summary.length > 160 ? `${summary.slice(0, 157).trimEnd()}…` : summary };
      }
      return {
        clientId, submitted: outcomes.length > 0, ...current, archived,
        nextAction: archived ? "none" : current.nextAction, instruction: archived ? undefined : current.instruction,
        lastFailure, attempts: outcomes,
      };
    }),
  };
}

(() => {
  const queue = typeof launcherQueue === "undefined" ? undefined : launcherQueue;
  if (queue) globalThis.getSmartCareBatchResults = async () => {
    const chart = queue.chart();
    if (!chart) throw new Error("Open a SmartCare chart to read the launcher's batch results.");
    const batches = await queue.request({ action: "batchResults", chartKey: chart.key });
    if (queue.chart()?.key !== chart.key) throw new Error("The open chart changed. Request the batch results again.");
    return batches.map(toSmartCareBatchReport);
  };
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
        .filing-error { background: #fff1a8; color: #4b3500; border-left: 3px solid #b67f08; border-radius: 5px; padding: 6px 8px; }
        #queue-failure { display: flex; align-items: flex-start; gap: 8px; }
        #queue-failure button { margin-left: auto; flex: none; }
        #queue-batches button { margin-top: 6px; }
        .batch-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 7px; align-items: start; }
        .batch-row summary { overflow-wrap: anywhere; }
        .batch-archive { font-size: 18px; line-height: 1; min-width: 30px; }
        #queue-batches li { display: block; }
        #queue-batches li small { display: block; margin-top: 3px; overflow-wrap: anywhere; }
        #queue-history pre { white-space: pre-wrap; overflow-wrap: anywhere; }
        #queue-batches ul { max-height: 13rem; overflow: auto; }
        #queue-batches p { margin-top: 4px; }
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
          <label><span id="input-label">Diagnosis JSON</span> <input type="file" accept=".json,application/json" required></label>
          <div id="filing-queue" hidden>
            <div id="queue-batches" hidden>
              <div id="active-batches"></div>
              <details id="batch-filing-history" hidden><summary>Batch filing history</summary><div></div></details>
            </div>
            <label><span id="queue-entry-label">Active filing queue</span> <select id="queue-entry"></select></label>
            <p id="queue-status" role="status"></p>
            <p id="queue-outcome-input" hidden></p>
            <label id="queue-input-label" hidden>Diagnosis input <select id="queue-input"></select></label>
            <ol id="queue-diagnoses" aria-label="Requested diagnoses"></ol>
            <p id="queue-document-state"></p>
            <p id="queue-evidence"></p>
            <div id="queue-failure" class="filing-error" hidden><div id="queue-error-details"><strong>Error</strong><p id="queue-reason"></p></div><button id="queue-dismiss" type="button" aria-controls="queue-error-details">Dismiss</button></div>
            <details id="queue-history" hidden><summary>Filing history</summary><div></div></details>
            <div id="queue-actions"><button id="queue-clear" type="button" title="Move this request to filing history">× Archive request</button></div>
            <label class="check"><input id="queue-archive" type="checkbox"> Show archived requests</label>
            <label id="queue-amendment-label" hidden><span>Refile corrected JSON</span> <input id="queue-amendment-file" type="file" accept=".json,application/json" disabled></label>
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
    const queueBatches = panel.querySelector<HTMLElement>("#queue-batches")!;
    const activeBatches = panel.querySelector<HTMLElement>("#active-batches")!;
    const batchHistory = panel.querySelector<HTMLDetailsElement>("#batch-filing-history")!;
    const archivedBatches = batchHistory.querySelector("div")!;
    const queueEntry = panel.querySelector<HTMLSelectElement>("#queue-entry")!;
    const queueEntryLabel = panel.querySelector<HTMLElement>("#queue-entry-label")!;
    const queueStatus = panel.querySelector<HTMLElement>("#queue-status")!;
    const queueOutcomeInput = panel.querySelector<HTMLElement>("#queue-outcome-input")!;
    const queueInput = panel.querySelector<HTMLSelectElement>("#queue-input")!;
    const queueInputLabel = panel.querySelector<HTMLElement>("#queue-input-label")!;
    const queueDiagnoses = panel.querySelector<HTMLOListElement>("#queue-diagnoses")!;
    const queueDocumentState = panel.querySelector<HTMLElement>("#queue-document-state")!;
    const queueEvidence = panel.querySelector<HTMLElement>("#queue-evidence")!;
    const queueReason = panel.querySelector<HTMLElement>("#queue-reason")!;
    const queueErrorDetails = panel.querySelector<HTMLElement>("#queue-error-details")!;
    const queueFailure = panel.querySelector<HTMLElement>("#queue-failure")!;
    const queueDismiss = panel.querySelector<HTMLButtonElement>("#queue-dismiss")!;
    const queueMessage = panel.querySelector<HTMLElement>("#queue-message")!;
    const queueClear = panel.querySelector<HTMLButtonElement>("#queue-clear")!;
    const queueArchive = panel.querySelector<HTMLInputElement>("#queue-archive")!;
    const queueHistory = panel.querySelector<HTMLDetailsElement>("#queue-history")!;
    const historyContents = queueHistory.querySelector("div")!;
    const amendmentFile = panel.querySelector<HTMLInputElement>("#queue-amendment-file")!;
    const amendmentLabel = panel.querySelector<HTMLElement>("#queue-amendment-label")!;
    const amendmentLabelText = amendmentLabel.querySelector("span")!;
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
    let batches: SmartCareQueueBatch[] = [];
    let loadingQueue = false;
    let updatingQueue = false;
    let queueGeneration = 0;
    let proposedAmendment: SmartCareAmendmentInput | undefined;
    const dismissedFailures = new Set<string>();
    if (queue) {
      file.required = false;
      panel.querySelector("#input-label")!.textContent = "Diagnosis JSON file for one client or a batch";
      queuePanel.hidden = false;
      renderQueue();
    }

    function selectedEntry() {
      return entries.find(entry => entry.id === queueEntry.value);
    }

    function renderQueue(selected = queueEntry.value) {
      queueEntryLabel.textContent = queueArchive.checked ? "Archived requests" : "Active filing queue";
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

    function renderBatches() {
      const expanded = new Map([...queueBatches.querySelectorAll("details")].map(details => [details.id, details.open]));
      queueBatches.hidden = !batches.length;
      const active = [];
      const archivedRows = [];
      for (const batch of batches) {
        const report = toSmartCareBatchReport(batch);
        if (report.cases.some(client => !client.archived)) active.push(renderBatch(batch, report, false, expanded));
        if (report.cases.some(client => client.archived)) archivedRows.push(renderBatch(batch, report, true, expanded));
      }
      activeBatches.replaceChildren(...active);
      archivedBatches.replaceChildren(...archivedRows);
      batchHistory.hidden = !archivedRows.length;
    }

    function renderBatch(batch: SmartCareQueueBatch, report: SmartCareBatchReport, archived: boolean, expanded: Map<string, boolean>) {
      const details = document.createElement("details");
      details.id = `${archived ? "archived-batch" : "batch"}-${batch.id}`;
      details.open = expanded.get(details.id) ?? true;
      const summary = document.createElement("summary");
      const filed = report.cases.filter(client => client.filed).length;
      summary.textContent = `${batch.source} · ${filed} of ${batch.clients.length} filed`;
      const interrupted = !archived && batch.clients.find(client => !client.archived && client.attempts.at(-1)?.interruption);
      const next = !archived && report.cases.find(client => !client.archived && !client.submitted);
      const instruction = document.createElement("p");
      instruction.hidden = !interrupted && !next;
      if (interrupted) instruction.textContent = `Restart the launcher to review the interrupted filing for client ${interrupted.clientId}.`;
      else if (next) instruction.textContent = `Open client ${next.clientId} in SmartCare to review and file.`;
      const list = document.createElement("ul");
      for (const [index, client] of report.cases.entries()) {
        if (client.archived !== archived) continue;
        const row = document.createElement("li");
        const outcome = attemptLabel(batch.clients[index].attempts.at(-1));
        row.textContent = `Client ${client.clientId} · ${outcome}`;
        if (client.lastFailure) {
          const note = document.createElement("small");
          note.className = "filing-error";
          const label = document.createElement("strong");
          label.textContent = client.needsAttention ? "Error" : "Earlier error";
          note.append(label, ` · ${client.lastFailure.summary}`);
          row.append(note);
        }
        list.append(row);
      }
      const download = document.createElement("button");
      download.type = "button";
      download.textContent = "Download results JSON";
      download.addEventListener("click", () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${batch.source.replace(/\.json$/i, "")}-results.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      });
      details.append(summary, instruction, list, download);
      if (archived) return details;
      const batchRow = document.createElement("div");
      batchRow.className = "batch-row";
      batchRow.append(details);
      if (batch.clients.every(client => client.archived || client.attempts.at(-1)?.result)) {
        const archive = document.createElement("button");
        archive.type = "button";
        archive.className = "batch-archive";
        archive.textContent = "×";
        archive.title = `Move ${batch.source} to batch filing history`;
        archive.setAttribute("aria-label", archive.title);
        archive.addEventListener("click", () => void archiveBatch(batch.id));
        batchRow.append(archive);
      }
      return batchRow;
    }

    async function archiveBatch(batchId: string) {
      if (!queue || !updateChart() || !queueChartKey || running || updatingQueue || loadingQueue) return;
      const key = queueChartKey;
      const generation = queueGeneration;
      updatingQueue = true;
      invalidateConfirmation();
      updateChart();
      queueMessage.textContent = "";
      try {
        await queue.request({ action: "archiveBatch", chartKey: key, batchId });
        if (generation === queueGeneration && queue.chart()?.key === key) {
          await refreshQueue(key, generation);
          if (generation === queueGeneration && !batchHistory.hidden) {
            batchHistory.open = true;
            batchHistory.querySelector("summary")?.focus();
          }
        }
      } catch (error) {
        if (generation === queueGeneration) queueMessage.textContent = (error as Error).message;
      } finally {
        updatingQueue = false;
        updateChart();
      }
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
      amendmentLabelText.textContent = verified ? "Refile corrected JSON" : "Upload corrected JSON";
      confirmRefile.textContent = verified ? "Confirm refile" : "File corrected draft";
      const priorRecord = verified && !evidence?.documentIds
        ? `Previously verified document ${verified.result.documentId}` : "";
      queueEvidence.textContent = [evidence?.records, priorRecord].filter(Boolean).join(" · ");
      queueReason.textContent = evidence?.reason ?? attempt?.interruption ?? "";
      renderFailure();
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

    function renderFailure() {
      const attempt = selectedEntry()?.attempts.at(-1);
      const dismissed = Boolean(attempt && dismissedFailures.has(attempt.id));
      queueFailure.hidden = !queueReason.textContent;
      queueErrorDetails.hidden = dismissed;
      queueDismiss.textContent = dismissed ? "Show failure details" : "Dismiss";
      queueDismiss.setAttribute("aria-expanded", String(!dismissed));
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

    async function refreshQueue(key: string, generation: number, selected?: string) {
      try {
        const listed = await queue!.request({ action: "list", chartKey: key });
        if (generation === queueGeneration && queue!.chart()?.key === key) {
          ({ entries, batches } = listed);
          renderBatches();
        }
      } catch (error) {
        if (generation === queueGeneration) queueMessage.textContent = (error as Error).message;
      } finally {
        if (generation === queueGeneration) {
          loadingQueue = false;
          renderQueue(selected);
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
      reviewLabel.textContent = assignment || trainingLauncher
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
        batches = [];
        renderBatches();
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
        const verified = entry && lastVerified(entry);
        const canFile = Boolean(entry && (!entry.archivedAt || entry.archivedAutomatically));
        const canAmend = canFile && Boolean(verified ? trainingLauncher : latest);
        amendmentLabel.hidden = !canAmend;
        amendmentFile.disabled = !ready || !canAmend || active || loadingQueue;
        confirmRefile.disabled = amendmentFile.disabled || !proposedAmendment || !reviewed.checked;
        cancelRefile.disabled = !ready;
        file.disabled ||= !queueChartKey || loadingQueue || updatingQueue;
        queueEntry.disabled = running || updatingQueue || loadingQueue || !entry;
        queueInput.disabled = running || updatingQueue;
        queueArchive.disabled = !ready || loadingQueue;
        for (const button of activeBatches.querySelectorAll<HTMLButtonElement>(".batch-archive")) {
          button.disabled = !ready || loadingQueue;
        }
        queueClear.disabled = !ready || !entry || Boolean(entry.archivedAt) || Boolean(entry.attempts.some(attempt => !attempt.result));
        queueClear.hidden = Boolean(entry?.archivedAt);
        submit.textContent = entry?.attempts.length ? "Retry" : "File unsigned draft";
        submit.hidden = Boolean(entry && !canFile);
        submit.disabled = !(ready && queueChartKey && canFile && !active && !proposedAmendment && reviewed.checked);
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
      queueDismiss.addEventListener("click", () => {
        const attempt = selectedEntry()?.attempts.at(-1);
        if (!attempt) return;
        if (dismissedFailures.has(attempt.id)) dismissedFailures.delete(attempt.id);
        else dismissedFailures.add(attempt.id);
        renderFailure();
      });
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
            await refreshQueue(key, generation);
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
        const targetAttempt = verified ?? entry?.attempts.at(-1);
        if (!selected || !updateChart() || amendmentFile.disabled || !entry || !targetAttempt?.result) return;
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
          proposedAmendment = { ...input, targetAttemptId: targetAttempt.id };
          amendmentTarget.textContent = verified
            ? `Refile ${selected.name} to document ${verified.result.documentId} for client ${entry.clientId}.`
            : `Review the corrected diagnosis rows in ${selected.name} for client ${entry.clientId}.`;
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
      confirmRefile.addEventListener("click", () => void runFiling("amend"));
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
          const input = await readQueueUpload(selected, clientId);
          if (!stillCurrent()) return;
          if ("clients" in input) {
            const id = await queue.request({ action: "addBatch", chartKey: key, source: selected.name, clients: input.clients });
            if (stillCurrent()) {
              queueArchive.checked = false;
              await refreshQueue(key, generation, id ?? undefined);
            }
            return;
          }
          const entry = await queue.request({ action: "add", chartKey: key, source: selected.name, ...input });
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
    async function runFiling(action: "submit" | "amend") {
      const clientId = updateChart();
      const confirmedChart = chartKey;
      const selected = file.files?.[0];
      let entry = selectedEntry();
      const amendment = action === "amend" ? proposedAmendment : undefined;
      const refile = Boolean(amendment && entry && lastVerified(entry));
      if (!clientId || (queue ? !entry : !selected) || (amendment ? confirmRefile.disabled : submit.disabled)) return;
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
            filingAction: amendment ? (refile ? "refile" : "correct") : entry!.attempts.length ? "retry" : "file",
            inputVersion: Number(queueInput.value), amendment,
          });
          queueAttemptId = started.attempt.id;
          queueTarget = started.target;
          if (!stillCurrent()) throw new Error("The chart changed before the filing runner could start.");
          entry = started.entry;
          entries = entries.map(item => item.id === entry!.id ? started.entry : item);
          queueArchive.checked = false;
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
          queueCorrection: refile,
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
          const finished = await queue!.request({ action: "finish", attemptId: queueAttemptId!, result });
          if (finished && stillCurrent()) {
            entries = entries.map(item => item.id === finished.id ? finished : item);
            queueArchive.checked = Boolean(finished.archivedAt);
          }
          if (queueChartKey) await refreshQueue(queueChartKey, queueGeneration, stillCurrent() ? entry!.id : undefined);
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

  async function readQueueUpload(file: File, clientId: string): Promise<SmartCareQueueInput | { clients: SmartCareBatchClientInput[] }> {
    const json = await file.text();
    let value: unknown;
    try { value = JSON.parse(json); } catch { throw new Error("Use a readable JSON diagnosis file."); }
    const list = Array.isArray(value) ? value :
      value && typeof value === "object" && "clients" in value && !("clientId" in value) ? value.clients : undefined;
    if (list === undefined) {
      const input = await smartCareParseFiling({ input: value });
      if ("status" in input) throw new Error(input.reason);
      if (input.clientId !== clientId) throw new Error("The JSON client ID does not match the open chart.");
      return { json, diagnoses: input.diagnoses };
    }
    if (!Array.isArray(list) || !list.length) throw new Error("Provide a JSON list with at least one client.");
    const clients = [];
    const ids = new Set<string>();
    for (const [index, record] of list.entries()) {
      const input = await smartCareParseFiling({ input: record });
      if ("status" in input) throw new Error(`Client entry ${index + 1} · ${input.reason}`);
      if (ids.has(input.clientId)) throw new Error(`Client entry ${index + 1} repeats client ID ${input.clientId}.`);
      ids.add(input.clientId);
      clients.push({ clientId: input.clientId, json: JSON.stringify(record, null, 2), diagnoses: input.diagnoses });
    }
    return { clients };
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

  function attemptLabel(attempt?: SmartCareAttemptStatus) {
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
    const code = "icd10" in result && result.icd10 ? `ICD-10 ${result.icd10}: ` : "";
    const instruction = smartCareNextAction(result.status).instruction;
    const reviewPending = needsReview && pending.size
      ? `Open ${pending.size === 1 ? "the listed item" : "each listed item"} still present in Unsaved Changes and compare its ordered diagnoses with the stored JSON. Ask the clinician to resolve any edits you cannot verify before retrying.` : "";
    return {
      state: result.observedDocument?.status ?? (verified ? "In Progress" : undefined),
      documentIds: ids,
      records: [ids && `Document ${ids}`, ...[...pending].map(id => `Unsaved Changes item ${id}`)].filter(Boolean).join(" · "),
      reason: [reason && `${code}${reason}`, instruction && !reason?.includes(instruction) ? instruction : "", reviewPending]
        .filter(Boolean).join(" "),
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
