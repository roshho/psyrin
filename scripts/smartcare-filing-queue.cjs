const { randomUUID } = require("node:crypto");
const { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const interrupted = {
  status: "recovery_required",
  reason: "The filing ended without a saved result. Review Documents and Unsaved Changes before trying again.",
};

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
    let recovered = false;
    const next = data.entries.map(entry => ({
      ...entry,
      attempts: entry.attempts.map(attempt => {
        if (attempt.result) return attempt;
        recovered = true;
        return { ...attempt, result: interrupted, finishedAt: new Date().toISOString() };
      }),
    }));
    if (recovered) save(next);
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

  function replace(entry) {
    save(entries.map(current => current.id === entry.id ? entry : current));
  }

  function summary(entry) {
    const { id, scope, archivedAt, inputs, attempts } = entry;
    return { id, clientId: scope.clientId, archivedAt, inputs, attempts };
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
    begin(chart, id, action, version, amendment) {
      load();
      const scope = scopeFor(chart);
      const entry = entries.find(item => item.id === id && inScope(item, scope));
      if (!entry || entry.archivedAt || (action === "file" ? entry.attempts.length :
        !["retry", "refile"].includes(action) || !entry.attempts.length)) {
        return { error: "Select an active request and review the chart before filing." };
      }
      if (entries.some(item => onChart(item, scope) && item.attempts.some(attempt => !attempt.result))) {
        return { error: "A filing is already in progress for this chart." };
      }
      const verified = entry.attempts.findLast(({ result }) =>
        result?.status === "filed" || result?.status === "already_filed");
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
      } else {
        input = inputs.find(item => item.version === version);
        if (!input) return { error: "Select a stored diagnosis input." };
      }
      const attempt = { id: randomUUID(), inputVersion: input.version, startedAt: new Date().toISOString() };
      const started = { ...entry, inputs, attempts: [...entry.attempts, attempt] };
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
    finish(attemptId, result) {
      const entry = entries.find(item => item.attempts.some(attempt => attempt.id === attemptId && !attempt.result));
      if (!entry) return;
      const attempts = entry.attempts.map(attempt => attempt.id !== attemptId ? attempt :
        { ...attempt, result: result ?? interrupted, finishedAt: new Date().toISOString() });
      replace({ ...entry, attempts });
    },
  };
}

module.exports = { createFilingQueue };
