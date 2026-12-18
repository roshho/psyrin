const { randomUUID } = require("node:crypto");
const { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const interrupted = {
  status: "recovery_required",
  reason: "The filing ended without a saved result. Review Documents and Unsaved Changes before trying again.",
};

function isVerified(result) {
  return result?.status === "filed" || result?.status === "already_filed";
}

function createFilingQueue(profile, environment, application) {
  const filename = join(profile, `filing-queue-${environment}.json`);
  let entries;

  function save(next) {
    const temporary = `${filename}.${randomUUID()}.tmp`;
    let renamed = false;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, JSON.stringify({ version: 1, entries: next }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, filename);
      renamed = true;
      entries = next;
      if (process.platform !== "win32") {
        const directory = openSync(profile, "r");
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
    } finally {
      if (!renamed) unlinkSync(temporary);
    }
  }

  function load() {
    if (entries) return;
    let data;
    try {
      data = JSON.parse(readFileSync(filename, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      entries = [];
      return;
    }
    if (data?.version !== 1 || !Array.isArray(data.entries)) throw new Error("Unknown filing queue format.");
    let changed = false;
    const next = data.entries.map(entry => {
      const attempts = entry.attempts.map(attempt => {
        if (attempt.result) return attempt;
        changed = true;
        return { ...attempt, result: interrupted, finishedAt: new Date().toISOString() };
      });
      const latest = attempts.at(-1);
      if (!entry.archivedAt && isVerified(latest?.result)) {
        changed = true;
        return { ...entry, attempts, archivedAt: latest.finishedAt ?? new Date().toISOString(), archivedAutomatically: true };
      }
      return { ...entry, attempts };
    });
    if (changed) save(next);
    else entries = next;
  }

  function scopeFor({ clientId, operator }) {
    return { environment, application, clientId, operator };
  }

  function onChart(entry, scope) {
    return entry.scope.environment === scope.environment && entry.scope.application === scope.application &&
      entry.scope.clientId === scope.clientId;
  }

  function inScope(entry, scope) {
    return onChart(entry, scope) && entry.scope.operator === scope.operator;
  }

  function belongsToOperator(entry, chart) {
    return entry.scope.environment === environment && entry.scope.application === application && entry.scope.operator === chart.operator;
  }

  function replace(entry) {
    save(entries.map(current => current.id === entry.id ? entry : current));
  }

  function summary(entry) {
    const { id, scope, archivedAt, archivedAutomatically, inputs, attempts } = entry;
    return { id, clientId: scope.clientId, archivedAt, archivedAutomatically, inputs, attempts };
  }

  function storedInput(chart, version, { source, json, diagnoses }) {
    if (typeof source !== "string" || typeof json !== "string" || !Array.isArray(diagnoses) ||
        JSON.parse(json)?.clientId !== chart.clientId) throw new Error("The JSON must match the open chart.");
    return { version, source, json, diagnoses };
  }

  // Recover interrupted entries as soon as the launcher has the Chrome profile.
  // A failed load can be retried from the panel, where the failure is visible.
  try { load(); } catch {}

  return {
    list(chart) {
      load();
      return entries.filter(entry => inScope(entry, scopeFor(chart))).map(summary);
    },
    listBatches(chart, interruptionFor) {
      load();
      const batches = new Map();
      for (const entry of entries) {
        const { batchId, scope, archivedAt, inputs, attempts } = entry;
        if (!batchId || !belongsToOperator(entry, chart)) continue;
        const batch = batches.get(batchId) ?? { id: batchId, source: inputs[0].source, clients: [] };
        batch.clients.push({
          clientId: scope.clientId, archived: Boolean(archivedAt),
          attempts: attempts.map(attempt => {
            const { inputVersion, result } = attempt;
            return {
              inputVersion,
              result: result && {
                status: result.status, filedJsonConflict: result.filedJsonConflict, reason: result.reason,
                icd10: result.icd10, documentId: result.documentId ?? result.matchingDocumentId ?? result.observedDocument?.id,
                documentStatus: result.observedDocument?.status,
              },
              interruption: interruptionFor(attempt),
            };
          }),
        });
        batches.set(batchId, batch);
      }
      return [...batches.values()];
    },
    add(chart, source, json, diagnoses) {
      load();
      const entry = {
        id: randomUUID(), scope: scopeFor(chart),
        inputs: [storedInput(chart, 1, { source, json, diagnoses })],
        attempts: [],
      };
      save([...entries, entry]);
      return summary(entry);
    },
    addBatch(chart, source, clients) {
      load();
      if (!Array.isArray(clients) || !clients.length) throw new Error("Provide at least one client in the batch.");
      const batchId = randomUUID();
      const ids = new Set();
      const added = clients.map(({ clientId, json, diagnoses }) => {
        if (typeof clientId !== "string" || !/^[1-9]\d*$/.test(clientId) || ids.has(clientId)) {
          throw new Error("Each batch entry needs a unique client ID.");
        }
        ids.add(clientId);
        const target = { ...chart, clientId };
        return { id: randomUUID(), batchId, scope: scopeFor(target), inputs: [storedInput(target, 1, { source, json, diagnoses })], attempts: [] };
      });
      save([...entries, ...added]);
      return added.find(entry => entry.scope.clientId === chart.clientId)?.id ?? null;
    },
    begin(chart, id, action, version, amendment) {
      load();
      const scope = scopeFor(chart);
      const entry = entries.find(item => item.id === id && inScope(item, scope));
      if (!entry || (entry.archivedAt && !entry.archivedAutomatically) || (action === "file" ? entry.attempts.length :
        !["retry", "correct", "refile"].includes(action) || !entry.attempts.length)) {
        return { error: "Select an active request and review the chart before filing." };
      }
      if (entries.some(item => onChart(item, scope) && item.attempts.some(attempt => !attempt.result))) {
        return { error: "A filing is already in progress for this chart." };
      }
      if (entry.batchId && entries.some(item => item.batchId === entry.batchId && item.attempts.some(attempt => !attempt.result))) {
        return { error: "A filing is already in progress for this batch. Finish or recover that filing before starting another client." };
      }
      const verified = entry.attempts.findLast(({ result }) => isVerified(result));
      const target = verified && {
        documentId: verified.result.documentId,
        checkpoint: verified.result.queueCheckpoint,
        diagnoses: entry.inputs.find(item => item.version === verified.inputVersion).diagnoses,
      };
      let inputs = entry.inputs;
      let input;
      if (action === "refile") {
        if (!target || verified.id !== amendment?.targetAttemptId) {
          return { error: "The verified filing changed. Review the intended document before refiling." };
        }
        input = storedInput(chart, inputs.at(-1).version + 1, amendment);
        inputs = [...inputs, input];
      } else if (action === "correct") {
        const latest = entry.attempts.at(-1);
        if (verified || !latest?.result || latest.id !== amendment?.targetAttemptId) {
          return { error: "The previous filing changed. Review the latest outcome before submitting corrected JSON." };
        }
        input = storedInput(chart, inputs.at(-1).version + 1, amendment);
        inputs = [...inputs, input];
      } else {
        input = inputs.find(item => item.version === version);
        if (!input) return { error: "Select a stored diagnosis input." };
      }
      const attempt = { id: randomUUID(), inputVersion: input.version, startedAt: new Date().toISOString() };
      const started = { ...entry, archivedAt: undefined, archivedAutomatically: undefined, inputs, attempts: [...entry.attempts, attempt] };
      replace(started);
      return { attempt, entry: summary(started), json: input.json, target };
    },
    archive(chart, id) {
      load();
      const entry = entries.find(item => item.id === id && inScope(item, scopeFor(chart)));
      if (!entry || entry.archivedAt || entry.attempts.some(attempt => !attempt.result)) {
        return { error: "Select an active request with no filing in progress." };
      }
      const archived = { ...entry, archivedAt: new Date().toISOString() };
      replace(archived);
      return summary(archived);
    },
    archiveBatch(chart, id) {
      load();
      const active = entries.filter(entry => entry.batchId && entry.batchId === id && !entry.archivedAt && belongsToOperator(entry, chart));
      if (!active.length || active.some(entry => !entry.attempts.at(-1)?.result)) {
        return { error: "Finish or archive the remaining requests before moving this batch to filing history." };
      }
      const archivedAt = new Date().toISOString();
      const ids = new Set(active.map(entry => entry.id));
      save(entries.map(entry => ids.has(entry.id) ? { ...entry, archivedAt } : entry));
      return {};
    },
    finish(attemptId, result) {
      const entry = entries.find(item => item.attempts.some(attempt => attempt.id === attemptId && !attempt.result));
      if (!entry) return;
      const finishedAt = new Date().toISOString();
      const attempts = entry.attempts.map(attempt => attempt.id !== attemptId ? attempt :
        { ...attempt, result: result ?? interrupted, finishedAt });
      const archive = isVerified(result) ? { archivedAt: finishedAt, archivedAutomatically: true } : {};
      const finished = { ...entry, ...archive, attempts };
      replace(finished);
      return summary(finished);
    },
  };
}

module.exports = { createFilingQueue };
