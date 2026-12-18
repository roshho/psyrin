type SmartCareFilingResult = import("./smartcare-api.mjs").SmartCareFilingResult;
type SmartCarePhase = import("./smartcare-api.mjs").SmartCarePhase;

type SmartCareQueueTarget = { documentId: string; diagnoses: SmartCareDiagnosisInput[]; checkpoint?: string };
type SmartCareQueueEvidence = {
  queueCheckpoint?: string;
  observedDocument?: { id: string; status: string };
  filedJsonConflict?: boolean;
};

type SmartCareFilingOptions = import("./smartcare-api.mjs").SmartCareFilingOptions & {
  onCheckpointWarning?: (clientId: string, changes: string[]) => void;
  confirmedChart?: string;
  queueFiling?: boolean;
  queueTarget?: SmartCareQueueTarget;
  queueCorrection?: boolean;
  queueChartKey?: string;
};

type SmartCareTrace = {
  moveTo: (phase: SmartCarePhase) => void;
  recordRequest: (operation: string, elapsedMs: number) => void;
  finish: () => void;
};

declare var smartCareFile: (file?: Blob, options?: SmartCareFilingOptions) => Promise<SmartCareFilingResult & SmartCareQueueEvidence>;
declare var smartCareFileDiagnosisDraft: typeof import("./smartcare-api.mjs").fileDiagnosisDraft;

(() => {
  const filingToken = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  const fingerprint = /^[a-f0-9]{64}$/;
  const recordNumber = /^[1-9]\d*$/;

  type CheckpointRow = [icd10: string, type: string, severity: string];

  type Attempt = {
    scope: SmartCareFilingScope;
    baseline?: string;
    inputHash: string;
    pendingId?: string;
    documentId?: string;
    documentVersion?: string;
    revisionHash?: string;
    restoring?: boolean;
    awaiting?: "autosave" | "save";
    autosaveToken: string;
    saveRejected?: boolean;
    validationPassed?: boolean;
    finished?: boolean;
  };

  class SmartCareWorkflowError extends Error {}
  class CheckpointWriteError extends SmartCareWorkflowError {}

  class PendingReview extends SmartCareWorkflowError {
    constructor(readonly pendingId: string, reason: string) {
      super(reason);
    }
  }

  globalThis.smartCareFile = (file, options) => runWithTiming({ file }, options);

  globalThis.smartCareFileDiagnosisDraft = async (input, options) => {
    let checkpointChanges: string[] | undefined;
    const result = await runWithTiming({ input }, {
      onTiming: options?.onTiming,
      confirmedDiscardedPendingId: options?.confirmedDiscardedPendingId,
      reviewedAssignmentPending: options?.reviewedAssignmentPending,
      onCheckpointWarning(_clientId, changes) { checkpointChanges = changes; },
    });
    return checkpointChanges && !("operation" in result) ? { ...result, checkpointChanges } : result;
  };

  async function runWithTiming(source: SmartCareFilingSource, options?: SmartCareFilingOptions): Promise<SmartCareFilingResult> {
    const trace = options?.onTiming ? startSmartCareTrace(options.onTiming) : undefined;
    try {
      return await runFiling(source, options, trace);
    } finally {
      trace?.finish();
    }
  }

  function parseAttempt(raw: string, scope: SmartCareFilingScope): Attempt {
    const value: unknown = JSON.parse(raw);
    if (isAttempt(value) && JSON.stringify(value.scope) === JSON.stringify(scope)) return value;
    throw new SmartCareWorkflowError("Invalid filing checkpoint.");
  }

  function isAttempt(value: unknown): value is Attempt {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const {
      baseline, inputHash, pendingId, documentId, documentVersion, revisionHash,
      restoring, awaiting, autosaveToken, saveRejected, validationPassed, finished,
    } = value as Record<string, unknown>;
    const fields = ["scope", "baseline", "inputHash", "pendingId", "documentId", "documentVersion", "revisionHash",
      "restoring", "awaiting", "autosaveToken", "saveRejected", "validationPassed", "finished"];
    if (Object.keys(value).some(key => !fields.includes(key)) ||
        (finished ? baseline !== undefined : typeof baseline !== "string" || !fingerprint.test(baseline)) ||
        typeof inputHash !== "string" || !fingerprint.test(inputHash) ||
        ![pendingId, documentId, documentVersion].every(id => id === undefined || (typeof id === "string" && recordNumber.test(id))) ||
        (revisionHash !== undefined && (typeof revisionHash !== "string" || !fingerprint.test(revisionHash))) ||
        typeof autosaveToken !== "string" || !filingToken.test(autosaveToken) ||
        ![restoring, saveRejected, validationPassed, finished].every(flag => flag === undefined || typeof flag === "boolean")) {
      return false;
    }
    if (awaiting !== undefined && awaiting !== "autosave" && awaiting !== "save") return false;
    if (awaiting && (documentId || restoring || saveRejected || Boolean(pendingId) !== (awaiting === "save"))) return false;
    if (saveRejected && (!pendingId || documentId)) return false;
    if (Boolean(documentVersion) !== Boolean(documentId) || Boolean(revisionHash) !== Boolean(documentId)) return false;
    if (!documentId && (validationPassed !== undefined || restoring || finished)) return false;
    if (finished && (!validationPassed || restoring || pendingId)) return false;
    return true;
  }

  async function runFiling(source: SmartCareFilingSource, options?: SmartCareFilingOptions, trace?: SmartCareTrace): Promise<SmartCareFilingResult> {
    if (!globalThis.document || !globalThis.location) {
      return { status: "preflight_failed", reason: "Run filing in the signed-in SmartCare browser tab." };
    }
    if (typeof globalThis.smartCareParseFiling !== "function" || typeof globalThis.smartCareReadback !== "function") {
      return { status: "preflight_failed", reason: "Load the SmartCare readback and preflight scripts before the filing script." };
    }
    const run = startSmartCareRun("preflight", trace);
    const input = await smartCareParseFiling(source);
    if ("status" in input) return input;
    try {
      run.requireOperation(input.clientId, "documents_list");
      if (options?.confirmedChart !== undefined) run.requireConfirmedChart(input.clientId, options.confirmedChart);
      const scope = run.filingScope(input.clientId);
      if (!globalThis.navigator?.locks) {
        run.requireFiling(input.clientId);
        throw new SmartCareWorkflowError("This browser cannot guard against concurrent filing attempts.");
      }
      return await navigator.locks.request(`smartcare-filing:${JSON.stringify(scope.slice(0, 4))}`, { ifAvailable: true }, async lock => {
        if (!lock) return { status: "preflight_failed", reason: "Another filing is running for this chart in this browser." };
        return fileOnChart(input, run, scope, options);
      });
    } catch (error) {
      if (error instanceof SmartCareContextError) return error.failure;
      return { status: "preflight_failed", reason: workflowReason(error, "The filing could not start.") };
    }
  }

  async function fileOnChart(
    input: SmartCareFilingInput, run: SmartCareRun, scope: SmartCareFilingScope, options?: SmartCareFilingOptions,
  ): Promise<SmartCareFilingResult & SmartCareQueueEvidence> {
    const { clientId, diagnoses } = input;
    const chartPrefix = `psyrin:filing:v2:${JSON.stringify(scope.slice(0, 4)).slice(0, -1)},`;
    const key = `psyrin:filing:v2:${JSON.stringify(scope)}`;
    const diagnosisRows = checkpointRows(diagnoses);
    const inputHash = await hashRows(diagnosisRows);

    function assertContext() {
      run.requireOperation(clientId, "documents_list");
    }

    async function readOnChart(documentId?: string, filingAttempt?: string, reuseVerifiedListing = false) {
      const result = await readSmartCare({ clientId, documentId, allDates: true }, run, filingAttempt, reuseVerifiedListing);
      if ("operation" in result) throw new SmartCareContextError(result);
      return result;
    }

    async function listDocuments() {
      const listed = await readOnChart();
      if (listed.status !== "listed") throw new SmartCareWorkflowError("The full SmartCare Documents list could not be confirmed.");
      return listed.documents;
    }

    function getPending() {
      return run.readChartPending(clientId);
    }

    function writeAttempt(attempt: Attempt) {
      try {
        if (localStorage.getItem(key) !== recorded) throw new Error();
        const next = JSON.stringify(attempt);
        localStorage.setItem(key, next);
        recorded = next;
      } catch {
        throw new CheckpointWriteError("The browser could not save the filing checkpoint.");
      }
      return attempt;
    }

    function finishAttempt(attempt: Attempt) {
      assertContext();
      writeAttempt({ ...attempt, baseline: undefined, pendingId: undefined, finished: true });
    }

    async function verifyOwnedDraft(attempt: Attempt, reuseVerifiedListing = false) {
      const read = await readOnChart(attempt.documentId, attempt.autosaveToken, reuseVerifiedListing);
      if (read.status === "not_in_progress") throw new SmartCareWorkflowError("The filing-owned draft is no longer In Progress.");
      if (read.status !== "read" || read.document.documentId !== attempt.documentId) {
        throw new SmartCareWorkflowError("reason" in read ? read.reason : "The filing-owned draft could not be confirmed in SmartCare.");
      }
      if (read.document.version !== attempt.documentVersion) {
        throw new SmartCareWorkflowError("The filing-owned draft version differs from the expected version.");
      }
      if (await hashRows(checkpointRows(read.diagnoses)) !== attempt.inputHash) {
        throw new SmartCareWorkflowError("The filing-owned draft's ordered diagnosis rows differ from the recorded rows.");
      }
      if (!read.revision || await hash(read.revision) !== attempt.revisionHash) {
        throw new SmartCareWorkflowError("The filing-owned draft's saved revision changed.");
      }
      return read;
    }

    async function verifyCompletedFiling(attempt: Attempt) {
      run.moveTo("verify");
      await verifyOwnedDraft(attempt);
      if (!run.assignment && (await getPending()).length) throw new SmartCareWorkflowError("SmartCare has unresolved pending work.");
      // SmartCare can retain a clinician's edits under the same document version.
      const { document: verified, documents } = await verifyOwnedDraft(attempt, true);
      const active = documents.filter(row => row.status === "In Progress");
      if (active.length !== 1 || active[0].documentId !== verified.documentId || active[0].version !== verified.version) {
        const found = active.map(row => `${row.documentId} (version ${row.version})`).join(", ") || "none";
        throw new SmartCareWorkflowError(`Expected one In Progress Diagnosis Document (${verified.documentId}, version ${verified.version}). Found ${found}.`);
      }
      assertContext();
    }

    type PendingItem = Awaited<ReturnType<typeof getPending>>[number];

    function matchesPendingIdentity(item: PendingItem, attempt: Attempt) {
      return item.id === attempt.pendingId && item.screen === "978" && item.documentId === "0" && !attempt.documentId;
    }

    async function verifyPending(item: PendingItem, token: string, expectedHash: string) {
      if (item.token !== token || item.screen !== "978") {
        throw new SmartCareWorkflowError("The pending item does not match the filing reference.");
      }
      const diagnoses = await run.readPendingEditor(clientId, item);
      const actualHash = await hashRows(checkpointRows(diagnoses));
      run.requireOperation(clientId, "pending_editor");
      if (actualHash !== expectedHash) {
        throw new SmartCareWorkflowError("The pending item's ordered diagnosis rows differ from the recorded rows.");
      }
    }

    function unconfirmedWriteReason(attempt: Attempt) {
      if (attempt.awaiting === "autosave") {
        return "The autosave outcome is unconfirmed. The filing has no verified SmartCare pending item ID. Review Unsaved Changes.";
      }
      if (attempt.awaiting === "save") {
        return "The save request was sent without a confirmed outcome. Review Documents and Unsaved Changes. " +
          "Reusing a draft requires SmartCare evidence linking the saved document to this filing attempt.";
      }
      return "The interrupted staging operation has no verified outcome. Review the filing in its original scope.";
    }

    async function restore(attempt: Attempt, discardedPendingId?: string) {
      run.moveTo("recovery");
      if (run.assignment) {
        if (attempt.awaiting === "save") {
          throw new SmartCareWorkflowError(unconfirmedWriteReason(attempt));
        }
        const documents = await listDocuments();
        const owned = documents.find(row => row.documentId === attempt.documentId);
        if (await hash(snapshot(documents.filter(row => row !== owned))) !== attempt.baseline) {
          throw new SmartCareWorkflowError("The chart differs from the recorded starting state.");
        }
        if (attempt.documentId) {
          if ((!owned && !attempt.restoring) || (owned && attempt.validationPassed !== false)) {
            throw new SmartCareWorkflowError("The saved draft needs review before restoration.");
          }
          if (run.assignmentPendingReview(clientId, options?.reviewedAssignmentPending === true)?.length !== 0) {
            throw new SmartCareWorkflowError("Refresh Unsaved Changes for this chart in SmartCare before restoring the rejected draft.");
          }
          if (owned) {
            const verified = await verifyOwnedDraft(attempt);
            if (await hash(snapshot(verified.documents.filter(row => row.documentId !== owned.documentId))) !== attempt.baseline) {
              throw new SmartCareWorkflowError("The chart changed before the rejected draft could be restored.");
            }
            writeAttempt({ ...attempt, restoring: true });
            await run.deleteFilingDraft(clientId, verified.document);
            if (await hash(snapshot(await listDocuments())) !== attempt.baseline) {
              throw new SmartCareWorkflowError("SmartCare did not confirm restoration of the starting Documents list.");
            }
          }
          clearAttempt();
          return;
        }
        if (attempt.awaiting === "autosave") {
          const pending = run.assignmentPendingReview(clientId, options?.reviewedAssignmentPending === true);
          if (!pending) throw new SmartCareWorkflowError("Open and review Unsaved Changes in SmartCare, then retry in the same chart.");
          if (pending.length) {
            const item = pending.find(entry => entry.token === attempt.autosaveToken && entry.documentId === "0");
            if (!item || pending.length !== 1) throw new SmartCareWorkflowError(unconfirmedWriteReason(attempt));
            await verifyPending(item, attempt.autosaveToken, attempt.inputHash);
            writeAttempt({ ...attempt, awaiting: undefined, pendingId: item.id });
            throw new PendingReview(item.id, "Review and discard this verified pending item in SmartCare, then confirm its discard.");
          }
        }
        if (attempt.pendingId && discardedPendingId !== attempt.pendingId) {
          throw new PendingReview(attempt.pendingId, "Review this filing's pending item in SmartCare and confirm its discard before retrying.");
        }
        if (attempt.pendingId && run.assignmentPendingReview(clientId, options?.reviewedAssignmentPending === true)?.length !== 0) {
          throw new PendingReview(attempt.pendingId, "Refresh Unsaved Changes in SmartCare and verify this chart's pending work is gone.");
        }
        run.confirmAssignmentPendingReview(clientId, options?.reviewedAssignmentPending === true);
        clearAttempt();
        return;
      }
      run.requireOperation(clientId, "pending_list");
      const rejected = attempt.saveRejected || attempt.validationPassed === false;
      if (rejected) run.requireOperation(clientId, "unsigned_save");
      const current = await listDocuments();
      const owned = current.find(row => row.documentId === attempt.documentId);
      if (await hash(snapshot(current.filter(row => row !== owned))) !== attempt.baseline) {
        if (attempt.awaiting) throw new SmartCareWorkflowError(unconfirmedWriteReason(attempt));
        throw new SmartCareWorkflowError("The chart differs from the recorded starting state.");
      }
      if (attempt.documentId && !owned && !attempt.restoring) {
        throw new SmartCareWorkflowError("The recorded draft is missing from the Documents list.");
      }
      if (owned) await verifyOwnedDraft(attempt);
      const pending = await getPending();
      const item = pending[0];
      if (rejected && item) {
        throw new SmartCareWorkflowError("SmartCare still has pending work after validation rejected the filing. Review the checkpoint in its original scope.");
      }
      if (attempt.awaiting === "autosave" && pending.length === 1 && item.documentId === "0" &&
          item.token === attempt.autosaveToken && run.hasPendingReferenceEvidence(clientId)) {
        await verifyPending(item, attempt.autosaveToken, attempt.inputHash);
        assertContext();
        writeAttempt({ ...attempt, pendingId: item.id, awaiting: undefined });
        throw new PendingReview(item.id, "Review and discard the verified filing item in SmartCare before retrying.");
      }
      if (attempt.awaiting || (!attempt.pendingId && !attempt.documentId)) {
        throw new SmartCareWorkflowError(unconfirmedWriteReason(attempt));
      }
      if (item) {
        if (pending.length !== 1 || !matchesPendingIdentity(item, attempt)) {
          throw new SmartCareWorkflowError("The pending work cannot be attributed safely to this filing.");
        }
        if (item.token === attempt.autosaveToken && run.hasPendingReferenceEvidence(clientId)) {
          await verifyPending(item, attempt.autosaveToken, attempt.inputHash);
          throw new PendingReview(item.id, "Review and discard the verified filing item in SmartCare before retrying.");
        }
        if (item.token && item.token !== attempt.autosaveToken) {
          throw new SmartCareWorkflowError("The pending item does not match the filing reference.");
        }
        throw new PendingReview(item.id, "The pending item's contents or version could not be confirmed. Review the item before discarding it.");
      }
      if (attempt.pendingId && !attempt.documentId && !rejected && attempt.pendingId !== discardedPendingId) {
        throw new PendingReview(attempt.pendingId,
          "The recorded autosave is missing from Unsaved Changes. Confirm its discard only if you reviewed and discarded it in SmartCare.");
      }
      if (owned) {
        run.requireOperation(clientId, "draft_delete");
        const { documents, document } = await verifyOwnedDraft(attempt);
        if (await hash(snapshot(documents.filter(row => row.documentId !== owned.documentId))) !== attempt.baseline) {
          throw new SmartCareWorkflowError("The chart differs from the recorded starting state.");
        }
        assertContext();
        attempt = writeAttempt({ ...attempt, restoring: true });
        await run.deleteFilingDraft(clientId, document);
      }
      if (await hash(snapshot(await listDocuments())) !== attempt.baseline || (await getPending()).length ||
          await hash(snapshot(await listDocuments())) !== attempt.baseline) {
        throw new SmartCareWorkflowError("SmartCare did not confirm restoration of the starting state.");
      }
      clearAttempt();
    }

    function clearAttempt() {
      assertContext();
      if (localStorage.getItem(key) !== recorded) {
        throw new CheckpointWriteError("The filing checkpoint changed during recovery.");
      }
      localStorage.removeItem(key);
      recorded = null;
    }

    function warnAboutCheckpoint(verifiedRows?: SmartCareStoredDiagnosis[]) {
      assertContext();
      const showWarning = options?.onCheckpointWarning ?? showCheckpointWarning;
      showWarning(clientId, verifiedRows ? describeDiagnosisChanges(checkpointRows(verifiedRows), diagnosisRows) : [
        "The diagnoses differ from the recorded input. Verified prior rows are unavailable.",
      ]);
    }

    async function verifyAssignmentMatch(documentId: string) {
      const before = await readOnChart(documentId);
      if (before.status !== "read" || !before.revision || await hashRows(checkpointRows(before.diagnoses)) !== inputHash ||
          !await run.validateAssignmentDraft(clientId, before.document)) return false;
      const after = await readOnChart(documentId);
      return after.status === "read" && before.revision === after.revision &&
        snapshot(before.documents) === snapshot(after.documents) && await hashRows(checkpointRows(after.diagnoses)) === inputHash;
    }

    run.filingScope(clientId);
    let prior: Attempt | undefined;
    let recorded: string | null;
    try {
      const keys = Object.keys(localStorage);
      if (keys.some(candidate => candidate !== key &&
          (candidate.startsWith(chartPrefix) ||
            (candidate.startsWith("psyrin:filing:v1:") && candidate.endsWith(`:${clientId}`))))) {
        return { status: "recovery_required", clientId, reason: "An unresolved filing checkpoint may belong to this chart. Review it in its original scope." };
      }
      recorded = localStorage.getItem(key);
      if (recorded !== null) prior = parseAttempt(recorded, scope);
    } catch {
      return {
        status: "recovery_required", clientId,
        reason: "The browser could not read a valid filing checkpoint. Review Documents and Unsaved Changes.",
      };
    }
    if (options?.queueCorrection) {
      return { status: "recovery_required", clientId, documentId: options.queueTarget?.documentId,
        reason: "Checked refiling requires the SmartCare sandbox launcher." };
    }
    if (options?.queueTarget) {
      const target = options.queueTarget;
      const documentId = target.documentId;
      const recovery = (reason: string): SmartCareFilingResult => ({ status: "recovery_required", clientId, documentId, reason });
      const expectedHash = await hashRows(checkpointRows(target.diagnoses));
      try {
        const read = await readOnChart(documentId);
        if (read.status !== "read" && read.status !== "not_in_progress") {
          return recovery("The verified Diagnosis Document could not be confirmed.");
        }
        const observedDocument = { id: documentId, status: read.document.status };
        if (read.status === "not_in_progress" || await hashRows(checkpointRows(read.diagnoses)) !== expectedHash) {
          return { status: "draft_conflict", clientId, documentIds: [documentId], filedJsonConflict: true, observedDocument,
            reason: "The verified Diagnosis Document differs from the filed rows or unsigned status." };
        }
        if (inputHash !== expectedHash) {
          return { status: "draft_conflict", clientId, documentIds: [documentId], observedDocument,
            reason: "The selected JSON differs from the verified filing." };
        }
        if (!prior?.finished || prior.documentId !== documentId || prior.inputHash !== expectedHash) {
          return { ...recovery("The browser could not confirm the verified filing checkpoint."), observedDocument };
        }
        await verifyCompletedFiling(prior);
        return { status: "already_filed", clientId, documentId };
      } catch (error) {
        return recovery(workflowReason(error, "The verified Diagnosis Document could not be confirmed."));
      }
    }
    if (prior) {
      const inputChanged = prior.inputHash !== inputHash;
      try {
        if (prior.finished && inputChanged) {
          let reason = "Changing a verified filing requires direct HTTP proof of a saved in-place correction and restoration of the original draft.";
          let verifiedRows: SmartCareStoredDiagnosis[] | undefined;
          try {
            verifiedRows = (await verifyOwnedDraft(prior)).diagnoses;
            if (!run.assignment && (await getPending()).length) reason = "SmartCare has unresolved pending work.";
          } catch (error) {
            if (error instanceof SmartCareContextError) throw error;
            reason = workflowReason(error, "The saved filing or Unsaved Changes could not be confirmed.");
          }
          warnAboutCheckpoint(verifiedRows);
          return { status: "draft_conflict", clientId, documentIds: [prior.documentId!], reason };
        }
        if (prior.validationPassed && prior.documentId && !prior.restoring && !inputChanged) {
          await verifyCompletedFiling(prior);
          if (!prior.finished) finishAttempt(prior);
          return { status: "already_filed", clientId, documentId: prior.documentId };
        }
        if (run.assignment && prior.awaiting === "save" && !inputChanged) {
          const documents = await listDocuments();
          const active = documents.filter(row => row.status === "In Progress");
          if (active.length === 1 && await hash(snapshot(documents.filter(row => row !== active[0]))) === prior.baseline &&
              await verifyAssignmentMatch(active[0].documentId)) {
            return { status: "already_filed", clientId, documentId: active[0].documentId };
          }
        }
        await restore(prior, options?.confirmedDiscardedPendingId);
      } catch (error) {
        if (inputChanged && error instanceof PendingReview) warnAboutCheckpoint();
        return recoveryResult(prior, error);
      }
    }

    run.moveTo("preflight");
    const prepared = await smartCarePrepare(input, run);
    if (prepared.status !== "prepared") return prepared;
    run.moveTo("check_chart");
    const existing = await listDocuments();
    const draft = await smartCareInspectDrafts(input, existing, run);
    if (draft.status !== "no_draft" && draft.status !== "matching_draft") return draft;
    const pendingBeforeFiling = run.assignment ? [] : await getPending();
    const pendingEvidence = options?.queueFiling && pendingBeforeFiling.length
      ? { pendingItemIds: pendingBeforeFiling.map(item => item.id) } : {};
    if (draft.status === "matching_draft") {
      if (run.assignment && await verifyAssignmentMatch(draft.documentId)) {
        return { status: "already_filed", clientId, documentId: draft.documentId };
      }
      const reason = "Unsigned validation evidence for the matching draft's stored version is unavailable.";
      return {
        status: "filing_blocked", clientId, matchingDocumentId: draft.documentId, ...pendingEvidence,
        reason: pendingBeforeFiling.length ? `${reason} SmartCare also has pending work that needs review.` : reason,
      };
    }
    if (pendingBeforeFiling.length) {
      return { status: "filing_blocked", clientId, ...pendingEvidence, reason: "SmartCare already has pending work that needs review." };
    }
    if (run.assignment) run.confirmAssignmentPendingReview(clientId, options?.reviewedAssignmentPending === true);

    const baseline = await hash(snapshot(existing));
    assertContext();
    let attempt = writeAttempt({ scope, baseline, inputHash, autosaveToken: crypto.randomUUID() });
    try {
      run.moveTo("stage");
      const { autosaveToken } = attempt;
      await run.stageFiling(prepared, autosaveToken, () => {
        attempt = writeAttempt({ ...attempt, awaiting: "autosave" });
      }, pendingId => {
        attempt = writeAttempt({ ...attempt, pendingId, awaiting: undefined });
      });
      const pending = run.assignment ? [run.assignmentPendingItem(clientId, attempt.pendingId!)] : await getPending();
      if (pending.length !== 1 || !matchesPendingIdentity(pending[0], attempt) ||
          (pending[0].token && pending[0].token !== autosaveToken)) {
        throw new SmartCareWorkflowError("The staged draft could not be confirmed in the pending list.");
      }
      await run.readPendingEditor(clientId, pending[0]);

      run.moveTo("save");
      await run.saveFiling(clientId, pending[0], autosaveToken, () => {
        attempt = writeAttempt({ ...attempt, awaiting: "save" });
      }, async receipt => {
        if ("revision" in receipt) {
          const { documentId, documentVersion, revision, validationPassed } = receipt;
          attempt = writeAttempt({ ...attempt, documentId, documentVersion, revisionHash: await hash(revision),
            validationPassed, awaiting: undefined });
        } else {
          attempt = writeAttempt({ ...attempt, saveRejected: true, awaiting: undefined });
        }
      });
      if (!attempt.documentId || !attempt.validationPassed) {
        throw new SmartCareWorkflowError("SmartCare did not establish successful unsigned validation.");
      }
      await verifyCompletedFiling(attempt);
      finishAttempt(attempt);
      return { status: "filed", clientId, documentId: attempt.documentId };
    } catch (error) {
      if (error instanceof SmartCareContextError || error instanceof SmartCareResponseError ||
          error instanceof CheckpointWriteError || attempt.validationPassed || (!attempt.documentId && !attempt.saveRejected)) {
        if (attempt.awaiting && !(error instanceof SmartCareContextError || error instanceof CheckpointWriteError)) {
          return recoveryResult(attempt, new SmartCareWorkflowError(unconfirmedWriteReason(attempt)));
        }
        return recoveryResult(attempt, error);
      }
      try {
        await restore(attempt);
        return { status: "filing_failed", clientId, reason: workflowReason(error, "The filing failed and the starting state was restored.") };
      } catch (restoreError) {
        return recoveryResult(attempt, restoreError);
      }
    }

    function recoveryResult(attempt: Attempt, error: unknown): SmartCareFilingResult {
      const pendingEvidence = options?.queueFiling && attempt.pendingId ? { pendingItemIds: [attempt.pendingId] } : {};
      if (error instanceof SmartCareContextError) {
        return { ...error.failure, status: "recovery_required", ...pendingEvidence };
      }
      return {
        status: "recovery_required", clientId, documentId: attempt.documentId, ...pendingEvidence,
        ...(error instanceof PendingReview ? { pendingReviewId: error.pendingId } : {}),
        reason: workflowReason(error, "The filing state could not be confirmed."),
      };
    }
  }

  function startSmartCareTrace(onTiming: NonNullable<SmartCareFilingOptions["onTiming"]>): SmartCareTrace {
    const started = performance.now();
    let phase: SmartCarePhase = "preflight";
    let phaseStarted = started;
    const phases = new Map<SmartCarePhase, number>();
    const requests = new Map<string, { operation: string; elapsedMs: number; count: number }>();

    function recordPhase(now: number) {
      phases.set(phase, (phases.get(phase) ?? 0) + now - phaseStarted);
    }

    function publish(now: number, finished: boolean) {
      try {
        onTiming({
          elapsedMs: now - started, phase, finished,
          phases: Array.from(phases, ([phase, elapsedMs]) => ({ phase, elapsedMs })),
          requests: Array.from(requests.values(), request => ({ ...request })),
        });
      } catch {
        // A display failure must not interrupt filing or recovery.
      }
    }

    publish(started, false);
    return {
      moveTo(next) {
        const now = performance.now();
        recordPhase(now);
        phase = next;
        phaseStarted = now;
        publish(now, false);
      },
      recordRequest(operation, elapsedMs) {
        const request = requests.get(operation) ?? { operation, elapsedMs: 0, count: 0 };
        request.elapsedMs += elapsedMs;
        request.count++;
        requests.set(operation, request);
      },
      finish() {
        const now = performance.now();
        recordPhase(now);
        publish(now, true);
      },
    };
  }

  function snapshot(documents: SmartCareDocument[]) {
    return JSON.stringify(documents.map(row => [row.documentId, row.status, row.version]).sort((a, b) => a[0].localeCompare(b[0])));
  }

  function checkpointRows(rows: readonly SmartCareDiagnosisInput[]): CheckpointRow[] {
    return rows.map(({ icd10, type, severity }) => [icd10, type, severity ?? ""]);
  }

  function hashRows(rows: readonly CheckpointRow[]) {
    return hash(JSON.stringify(rows));
  }

  async function hash(data: string) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function describeDiagnosisChanges(checkpoint: CheckpointRow[], requested: CheckpointRow[]) {
    function byCode(rows: CheckpointRow[]) {
      const descriptions = new Map<string, string>();
      for (const [code, type, severity] of rows) {
        const description = severity ? `${type} with ${severity} severity` : type;
        const previous = descriptions.get(code);
        descriptions.set(code, previous ? `${previous} / ${description}` : description);
      }
      return descriptions;
    }

    const before = byCode(checkpoint);
    const after = byCode(requested);
    const changes: string[] = [];
    for (const code of new Set([...before.keys(), ...after.keys()])) {
      const original = before.get(code);
      const replacement = after.get(code);
      if (original === replacement) continue;
      if (!original) changes.push(`Added ${code} (${replacement}).`);
      else if (!replacement) changes.push(`Removed ${code} (${original}).`);
      else changes.push(`${code} changed from ${original} to ${replacement}.`);
    }
    if (!changes.length) {
      const codes = (rows: CheckpointRow[]) => rows.map(([code]) => code).join(", ");
      changes.push(`Diagnosis order changed from ${codes(checkpoint)} to ${codes(requested)}.`);
    }
    return changes;
  }

  function showCheckpointWarning(clientId: string, changes: string[]) {
    const id = "psyrin-checkpoint-warning";
    document.getElementById(id)?.remove();

    const dialog = document.createElement("dialog");
    dialog.id = id;
    dialog.setAttribute("aria-labelledby", `${id}-title`);
    dialog.setAttribute("aria-describedby", `${id}-description`);
    Object.assign(dialog.style, {
      position: "fixed",
      inset: "0",
      margin: "auto",
      width: "min(34rem, calc(100vw - 2rem))",
      height: "fit-content",
      maxHeight: "80vh",
      boxSizing: "border-box",
      overflow: "auto",
      overflowWrap: "anywhere",
      padding: "1.25rem",
      border: "1px solid GrayText",
      borderRadius: "0.5rem",
      background: "Canvas",
      color: "CanvasText",
    });

    const title = document.createElement("h2");
    title.id = `${id}-title`;
    title.textContent = "Diagnosis input differs from the filing checkpoint";
    const description = document.createElement("p");
    description.id = `${id}-description`;
    description.textContent = `The new input for chart ${clientId} differs from the previous filing input in this browser. See the filing result for the status of the SmartCare draft.`;
    const list = document.createElement("ul");
    for (const change of changes) {
      const item = document.createElement("li");
      item.textContent = change;
      list.append(item);
    }

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "Dismiss";
    dismiss.autofocus = true;
    dismiss.addEventListener("click", () => {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.remove();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.append(title, description, list, dismiss);
    document.body.append(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
  }

  function workflowReason(error: unknown, fallback: string) {
    return error instanceof SmartCareWorkflowError || error instanceof SmartCareResponseError ? error.message : fallback;
  }

})();
