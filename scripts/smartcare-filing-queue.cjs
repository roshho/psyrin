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
    const { id, scope, inputs, attempts } = entry;
    return {
      id, clientId: scope.clientId,
      inputs: inputs.map(({ version, source, diagnoses }) => ({ version, source, diagnoses })),
      attempts,
    };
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
      if (typeof source !== "string" || typeof json !== "string" || !Array.isArray(diagnoses) ||
          JSON.parse(json)?.clientId !== chart.clientId) throw new Error("The JSON must match the open chart.");
      const entry = {
        id: randomUUID(), scope: scopeFor(chart),
        inputs: [{ version: 1, source, json, diagnoses }],
        attempts: [],
      };
      save([...entries, entry]);
      return summary(entry);
    },
    begin(chart, id) {
      load();
      const scope = scopeFor(chart);
      const entry = entries.find(item => item.id === id && inScope(item, scope));
      if (!entry || entry.attempts.length) return { error: "Select a queued request and review the chart before filing." };
      if (entries.some(item => onChart(item, scope) && item.attempts.some(attempt => !attempt.result))) {
        return { error: "A filing is already in progress for this chart." };
      }
      const input = entry.inputs[0];
      const attempt = { id: randomUUID(), inputVersion: input.version, startedAt: new Date().toISOString() };
      replace({ ...entry, attempts: [...entry.attempts, attempt] });
      return { attempt, json: input.json };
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
