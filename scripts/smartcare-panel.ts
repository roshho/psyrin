declare var smartCareOpenPanel: () => void;

(() => {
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

    let running = false;
    let chartKey = "";
    let recoveryKey = "";
    let pendingReviewId: string | undefined;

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
      const id = context.clientId;
      let scope: SmartCareFilingScope | undefined;
      let next = "";
      let scopeMessage = "Open a signed-in SmartCare training chart.";
      let assignment = false;
      if (/^[1-9]\d*$/.test(id)) {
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
      const nextRecovery = scope ? JSON.stringify([scope, context.timestamp]) : "";
      if (nextRecovery !== recoveryKey) {
        pendingReviewId = undefined;
        discardConfirmed.checked = false;
        recoveryKey = nextRecovery;
      }
      chart.textContent = scope ? `Current client ${id}` : scopeMessage;
      const ready = Boolean(scope) && !running;
      for (const input of [file, reviewed, discardConfirmed]) input.disabled = !ready;
      recovery.hidden = !pendingReviewId;
      submit.disabled = !(ready && file.files?.length && reviewed.checked);
      close.disabled = running;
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
    close.addEventListener("click", () => {
      outsidePanel.abort();
      host.remove();
    });
    progress.addEventListener("cancel", event => event.preventDefault());
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const clientId = updateChart();
      const confirmedChart = chartKey;
      const selected = file.files?.[0];
      if (!clientId || !selected || submit.disabled) return;
      const runRecoveryKey = recoveryKey;
      const confirmedDiscardedPendingId = discardConfirmed.checked ? pendingReviewId : undefined;
      running = true;
      status.hidden = true;
      checkpointChanges.hidden = true;
      timingPanel.hidden = true;
      requestTiming.hidden = true;
      requestTiming.open = false;
      updateChart();
      try {
        progressClient.textContent = `Client ${clientId}`;
        progressPhase.textContent = `${phaseNames.preflight}…`;
        progress.showModal();
        const result = await globalThis.smartCareFile(selected, {
          confirmedChart,
          reviewedAssignmentPending: true,
          confirmedDiscardedPendingId,
          onCheckpointWarning(_clientId, changes) {
            checkpointList.replaceChildren(...changes.map(change => {
              const item = document.createElement("li");
              item.textContent = change;
              return item;
            }));
            checkpointChanges.open = true;
            checkpointChanges.hidden = false;
          },
          onTiming(timing) {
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
      } catch {
        showStatus("The filing runner stopped unexpectedly. Review Documents and Unsaved Changes before trying again.");
      } finally {
        if (progress.open) progress.close();
        discardConfirmed.checked = false;
        running = false;
        updateChart();
        status.focus();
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
