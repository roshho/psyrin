type SmartCareFilingResult = import("./smartcare-api.mjs").SmartCareFilingResult;
type SmartCarePhase = import("./smartcare-api.mjs").SmartCarePhase;

type SmartCareFilingOptions = import("./smartcare-api.mjs").SmartCareFilingOptions & {
  onCheckpointWarning?: (clientId: string, changes: string[]) => void;
};

type SmartCareTrace = {
  moveTo: (phase: SmartCarePhase) => void;
  recordRequest: (operation: string, elapsedMs: number) => void;
  finish: () => void;
};

declare var smartCareFile: (file?: Blob, options?: SmartCareFilingOptions) => Promise<SmartCareFilingResult>;
declare var smartCareFileDiagnosisDraft: typeof import("./smartcare-api.mjs").fileDiagnosisDraft;

(() => {
  const documentPath = "BasePages/Documents.aspx";
  const documentQuery = { scId: "978", isExternalURL: "false", isPopUp: "False" };
  const pendingPath = "AjaxUnSavedChanges.aspx";
  const documentNamespace = "http://tempuri.org/DataSetDocumentMaster.xsd";
  const schemaInstance = "http://www.w3.org/2001/XMLSchema-instance";
  const initialDocumentVersion = "1";
  const filingReference = "PsyrinFilingAttempt";
  const filingToken = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

  type CheckpointRow = [icd10: string, type: string, severity: string];

  type Attempt = {
    baseline: string;
    inputHash: string;
    diagnosisRows?: CheckpointRow[];
    pendingId?: string;
    documentId?: string;
    documentVersion?: string;
    documentRevision?: string;
    restoring?: boolean;
    awaiting?: "autosave" | "save";
    autosaveToken?: string;
    saveRejected?: boolean;
    validationPassed?: boolean;
    finished?: boolean;
    amendment?: Amendment;
  };

  type Amendment = {
    rows: CheckpointRow[];
    revision: string;
    beforeHash: string;
    token: string;
    pendingId?: string;
    savedRevision?: string;
    phase: "staging" | "autosave" | "save" | "validated" | "rejected";
    restoring?: boolean;
  };

  class CheckpointWriteError extends Error {}

  class PendingReview extends Error {
    constructor(readonly pendingId: string, reason: string) {
      super(reason);
    }
  }

  globalThis.smartCareFile = (file, options) => runWithTiming({ file }, options);

  globalThis.smartCareFileDiagnosisDraft = async (input, options) => {
    let checkpointChanges: string[] | undefined;
    const result = await runWithTiming({ input }, {
      ...options,
      onCheckpointWarning(_clientId, changes) { checkpointChanges = changes; },
    });
    return checkpointChanges ? { ...result, checkpointChanges } : result;
  };

  async function runWithTiming(source: SmartCareFilingSource, options?: SmartCareFilingOptions): Promise<SmartCareFilingResult> {
    const trace = options?.onTiming ? startSmartCareTrace(options.onTiming) : undefined;
    try {
      return await runFiling(source, options, trace);
    } finally {
      trace?.finish();
    }
  }

  function isStringTriplet(value: unknown): value is [string, string, string] {
    return Array.isArray(value) && value.length === 3 && value.every(field => typeof field === "string");
  }

  function parseAttempt(raw: string): Attempt {
    const value: unknown = JSON.parse(raw);
    if (isAttempt(value)) return value;
    throw new Error("Invalid filing checkpoint.");
  }

  function isAttempt(value: unknown): value is Attempt {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const {
      baseline, inputHash, diagnosisRows, pendingId, documentId, documentVersion, documentRevision,
      restoring, awaiting, autosaveToken, saveRejected, validationPassed, finished, amendment,
    } = value as Record<string, unknown>;
    const documentNumber = /^[1-9]\d*$/;
    if (typeof baseline !== "string" || typeof inputHash !== "string" || !/^[a-f0-9]{64}$/.test(inputHash) ||
        (diagnosisRows !== undefined &&
          (!Array.isArray(diagnosisRows) || !diagnosisRows.length || !diagnosisRows.every(isStringTriplet))) ||
        ![pendingId, documentId].every(id => id === undefined || (typeof id === "string" && documentNumber.test(id))) ||
        (documentVersion !== undefined && (typeof documentVersion !== "string" || !documentVersion)) ||
        (documentRevision !== undefined && (typeof documentRevision !== "string" || !documentRevision)) ||
        (autosaveToken !== undefined && (typeof autosaveToken !== "string" || !filingToken.test(autosaveToken))) ||
        ![restoring, saveRejected, validationPassed, finished].every(flag => flag === undefined || typeof flag === "boolean")) {
      return false;
    }
    if (awaiting !== undefined && awaiting !== "autosave" && awaiting !== "save") return false;
    if (awaiting && (documentId || restoring || saveRejected || Boolean(pendingId) !== (awaiting === "save"))) return false;
    if (saveRejected && (!pendingId || documentId)) return false;
    if ((documentVersion || documentRevision || validationPassed !== undefined || finished) && !documentId) return false;
    // Older builds also recorded restoration before discarding an identified pending item.
    if (restoring && !pendingId && !documentId) return false;
    if (finished && (!validationPassed || restoring)) return false;
    if (amendment !== undefined && (!finished || !diagnosisRows || !isAmendment(amendment))) return false;

    const documents: unknown = JSON.parse(baseline);
    return Array.isArray(documents) && documents.every(row =>
      isStringTriplet(row) && documentNumber.test(row[0]) && row[0] !== documentId && row[1] !== "" && row[2] !== "");
  }

  function isAmendment(value: unknown): value is Amendment {
    if (!value || typeof value !== "object") return false;
    const { rows, revision, beforeHash, token, pendingId, savedRevision, phase, restoring } = value as Record<string, unknown>;
    return Array.isArray(rows) && !!rows.length && rows.every(isStringTriplet) &&
      typeof revision === "string" && !!revision && typeof token === "string" && filingToken.test(token) &&
      typeof beforeHash === "string" && /^[a-f0-9]{64}$/.test(beforeHash) &&
      (savedRevision === undefined || (typeof savedRevision === "string" && !!savedRevision)) &&
      (restoring === undefined || typeof restoring === "boolean") &&
      (phase === "staging" ? pendingId === undefined : phase === "autosave" ?
        pendingId === undefined || (typeof pendingId === "string" && /^[1-9]\d*$/.test(pendingId)) :
        (phase === "save" || phase === "validated" || phase === "rejected") &&
        typeof pendingId === "string" && /^[1-9]\d*$/.test(pendingId));
  }

  async function runFiling(source: SmartCareFilingSource, options?: SmartCareFilingOptions, trace?: SmartCareTrace): Promise<SmartCareFilingResult> {
    if (!globalThis.document || !globalThis.location) {
      return { status: "preflight_failed", reason: "Run filing in the signed-in SmartCare browser tab." };
    }
    if (typeof globalThis.smartCarePrepare !== "function" || typeof globalThis.smartCareReadback !== "function") {
      return { status: "preflight_failed", reason: "Load the SmartCare readback and preflight scripts before the filing script." };
    }
    const context = smartCareContext();
    const input = await smartCarePrepare(source, trace);
    if (input.status !== "prepared") return input;
    try {
      trace?.moveTo("check_chart");
      if (!navigator.locks) throw new Error("This browser cannot guard against concurrent filing attempts.");
      return await navigator.locks.request(`smartcare-filing:${input.clientId}`, { ifAvailable: true }, async lock => {
        if (!lock) return { status: "preflight_failed", reason: "Another filing is running for this chart in this browser." };
        return fileOnChart(input, context, options, trace);
      });
    } catch (error) {
      if (error instanceof SmartCareContextError) return { status: error.status, clientId: input.clientId, reason: error.message };
      return { status: "preflight_failed", reason: error instanceof Error ? error.message : "The filing could not start." };
    }
  }

  async function fileOnChart(
    input: SmartCarePreparedInput, context: ReturnType<typeof smartCareContext>, options?: SmartCareFilingOptions,
    trace?: SmartCareTrace,
  ): Promise<SmartCareFilingResult> {
    const { clientId, diagnoses, mappings } = input;
    const { timestamp, historyId, bannerTab, operator } = context;
    const key = `psyrin:filing:v1:${operator}:${clientId}`;
    const base = new URL("../", location.href);
    const diagnosisRows = checkpointRows(diagnoses);
    const inputHash = await hashRows(diagnosisRows);

    function assertContext() {
      assertSmartCareContext(context, clientId, "filing");
      if (!/^\d+$/.test(operator) || !/^\d+$/.test(historyId) || !/^\d+$/.test(bannerTab)) {
        throw new SmartCareContextError("session_unavailable", "SmartCare did not identify the operator or active page.");
      }
    }

    function post(
      path: string, query: Record<string, string>, body: Record<string, string> = {}, recordReceipt?: (text: string) => void,
    ) {
      const url = new URL(path, base);
      url.search = new URLSearchParams(query).toString();
      return smartCarePost(url, body, assertContext, { trace, recordReceipt });
    }

    async function readOnChart(documentId?: string) {
      assertContext();
      const result = await smartCareReadback({ clientId, documentId, allDates: true }, trace);
      assertContext();
      if (result.status === "session_unavailable" || result.status === "wrong_client") {
        throw new SmartCareContextError(result.status, result.reason);
      }
      return result;
    }

    async function listDocuments() {
      const listed = await readOnChart();
      if (listed.status !== "listed") throw new Error("The full SmartCare Documents list could not be confirmed.");
      return listed.documents;
    }

    async function stageRows(
      xml: Element, rows: readonly SmartCareDiagnosisInput[], catalog: Map<string, SmartCareCatalogMapping>, versionId = "-1",
    ) {
      for (const stored of xml.querySelectorAll("DocumentDiagnosisCodes")) {
        if (stored.querySelector("RecordDeleted")?.textContent === "Y") continue;
        const rowId = stored.querySelector("DocumentDiagnosisCodeId")?.textContent ?? "";
        const idPattern = versionId === "-1" ? /^-[1-9]\d*$/ : /^[1-9]\d*$/;
        if (!idPattern.test(rowId) || stored.querySelector("DocumentVersionId")?.textContent !== versionId) {
          throw new Error(versionId === "-1"
            ? "The copied diagnosis could not be identified as a row in the new draft."
            : "A diagnosis row could not be attributed to the document being staged.");
        }
        const removed = await post("BasePages/Detail.aspx", documentQuery, {
          action: "DeleteCustomGrid", UCName: "/ICD10Diagnosis/Documents/ICDTenDiagnosis.ascx", parentChildUcName: "CustomGrid",
          PrimaryKey: "DocumentDiagnosisCodeId", PrimaryKeyValue: rowId, TabIndex: "0", dataGridID: "CustomGrid", historyId,
          gridSourceFilter: "IsNull(RecordDeleted,'N')<>'Y'", FormSectionGroupId: "", DFACommonControlId: "",
        });
        if (pageResponse(removed).ErrorInfo) throw new Error("SmartCare rejected removal of a staged diagnosis row.");
        stored.remove();
      }
      for (const [index, row] of rows.entries()) {
        const mapping = catalog.get(row.icd10);
        if (!mapping) throw new Error(`The SmartCare mapping for ${row.icd10} was lost.`);
        const inserted = await post("BasePages/Detail.aspx", documentQuery, {
          action: "InsertCustomGrid", ajaxRequest: "true", UCName: "/ICD10Diagnosis/Documents/ICDTenDiagnosis.ascx",
          parentChildUcName: "CustomGrid", xmlstring: diagnosisXml(row, mapping, index + 1, versionId),
          PrimaryKey: "DocumentDiagnosisCodeId", PrimaryKeyValue: "", GridDivName: "InsertGrid", dataGridID: "undefined",
          gridSourceFilter: "", TabIndex: "0", CurrentBannerTabIndex: bannerTab, historyId, gridSortOrder: "", FormSectionGroupId: "",
        });
        if (pageResponse(inserted).ErrorInfo || !inserted.includes(row.icd10)) {
          throw new Error(`SmartCare did not confirm the staged diagnosis ${row.icd10}.`);
        }
      }
    }

    function autosaveDraft(xml: Element, token: string, recordReceipt: (text: string) => void) {
      const tables = Object.fromEntries([...xml.children].filter(table => table.localName !== "DocumentDiagnosisCodes").map(table =>
        [table.localName, Object.fromEntries([...table.children].map(field => [field.localName, field.textContent]))]));
      return post(pendingPath, { scId: "978", FunctionName: "Autosave", KeyFieldValue: "0" }, {
        UnsavedChangesXML: JSON.stringify({ DataSetDocumentMaster: { ...tables, ...namespaces() } }),
        UnsavedChangeId: "0", TableList: "DocumentDiagnosis,DocumentDiagnosisFactors", callBackFunctionName: "",
        CustomScreenFilters: `${filingReference}=${token}`, ParentChildXML: "null", CurrentTabId: bannerTab, xml2jsonSuccess: "Y",
      }, recordReceipt);
    }

    function saveDraft(documentId: string, pendingId: string, authorId: string, author: string, recordReceipt: (text: string) => void) {
      // SmartCare uses a separate action to sign or complete a document.
      return post(documentPath, documentQuery, {
        action: "update", ajaxRequest: "true", '"': "", TabIndex: "0", historyId,
        xmlString: JSON.stringify({ DataSetDocumentMaster: namespaces() }), BrowserWindowTimeStamp: timestamp ?? "",
        xml2jsonSuccess: "Y", DFATabIndex: "undefined",
        requestParametersValues: [
          `UnsavedChangeId=${pendingId}`, `documentId=${documentId}`, "DocumentNavigationId=0", "DocumentNavigationName=Diagnosis Document",
          "IsRecordExistForProxy=0", `newAuhorId=${authorId}`, `newauthorname=${author}`, "associatedNoteScreenId=0",
          "KeyScreenTabName=", "checkForWarnings=1", "ActionSignOrComplete=true",
        ].join("^"),
      }, recordReceipt);
    }

    async function getPending() {
      const result = JSON.parse(await post(pendingPath, { FunctionName: "GetUnsavedChangesList" }));
      if (result.Error || typeof result.UnsavedChangeHTML !== "string") throw new Error("The SmartCare pending list could not be confirmed.");
      if (result.UnsavedChangeHTML === "" && result.UnsavedChangeId === 0) return [];
      const page = new DOMParser().parseFromString(result.UnsavedChangeHTML, "text/html");
      const entries = [...page.querySelectorAll("a[href], [onclick]")];
      if (entries.length === 0) throw new Error("SmartCare returned unrecognized pending work.");
      return entries.map(element => {
        const handler = element.getAttribute("onclick") ?? "";
        const match = handler.match(/^OpenUnsavedChangesDocument\(\s*\d+,\s*(\d+),\s*unescape\('[^']*'\),\s*\d+,\s*unescape\('[^']*'\),\s*(\d+),\s*(\d+),\s*\d+,\s*unescape\('[^']*'\),\s*\d+,\s*(\d+),\s*(\d+)(?:,\s*'[^']*',\s*unescape\('([^']*)'\))?/);
        if (!match) throw new Error("SmartCare returned an unrecognized pending item.");
        const [, screen, client, selectedClient, id, documentId, encodedFilters] = match;
        const token = encodedFilters?.match(/(?:^|%5E)(?:%23text%3D)?PsyrinFilingAttempt%3D([a-f0-9-]+)(?:%5E|$)/i)?.[1];
        return { screen, client, selectedClient, id, documentId, token };
      });
    }

    function writeAttempt(attempt: Attempt) {
      try {
        localStorage.setItem(key, JSON.stringify(attempt));
      } catch {
        throw new CheckpointWriteError("The browser could not save the filing checkpoint.");
      }
      return attempt;
    }

    async function verifyOwnedDraft(attempt: Attempt) {
      const read = await readOnChart(attempt.documentId);
      if (read.status === "not_in_progress") throw new Error("The filing-owned draft is no longer In Progress.");
      if (read.status !== "read" || read.document.documentId !== attempt.documentId) {
        throw new Error("reason" in read ? read.reason : "The filing-owned draft could not be confirmed in SmartCare.");
      }
      if (read.document.version !== (attempt.documentVersion ?? initialDocumentVersion)) {
        throw new Error("The filing-owned draft version differs from the expected version.");
      }
      if (await hashRows(checkpointRows(read.diagnoses)) !== attempt.inputHash) {
        throw new Error("The filing-owned draft's ordered diagnosis rows differ from the recorded rows.");
      }
      if (attempt.documentRevision && read.revision !== attempt.documentRevision) {
        throw new Error("The filing-owned draft's stored revision or modification time changed.");
      }
      return read;
    }

    async function verifyCompletedFiling(attempt: Attempt) {
      trace?.moveTo("verify");
      await verifyOwnedDraft(attempt);
      if ((await getPending()).length) throw new Error("SmartCare has unresolved pending work.");
      // SmartCare can retain a clinician's edits under the same document version.
      const { document: verified, documents, revision } = await verifyOwnedDraft(attempt);
      const active = documents.filter(row => row.status === "In Progress");
      if (active.length !== 1 || active[0].documentId !== verified.documentId || active[0].version !== verified.version) {
        const found = active.map(row => `${row.documentId} (version ${row.version})`).join(", ") || "none";
        throw new Error(`Expected one In Progress Diagnosis Document (${verified.documentId}, version ${verified.version}). Found ${found}.`);
      }
      return { ...verified, revision };
    }

    async function requestReadOnlyValidation(documentId: string) {
      const result = pageResponse(await post(documentPath, documentQuery, {
        action: "validatedocument", ajaxRequest: "true", historyId,
        requestParametersValues: `documentId=${documentId}^DocumentNavigationId=0^DocumentNavigationName=Diagnosis Document^noteType=0`,
      }));
      return result.Action === "validatedocument" && String(result.ClientId) === clientId && Number(result.ScreenId) === 978 &&
        String(result.HistoryId) === historyId && result.RequestProcessed === true && Number(result.UnsavedChangeId) === 0 &&
        result.ValidationInfoHTML === "" && result.ErrorInfo === "" && result.ErrorHTML === "" &&
        (result.WarningInfoHTML === "" || result.WarningInfoHTML === null);
    }

    async function validateExistingDraft(documentId: string, startingDocuments: SmartCareDocument[], expectedHash = inputHash) {
      const before = await readOnChart(documentId);
      if (before.status !== "read" || !before.revision || snapshot(before.documents) !== snapshot(startingDocuments) ||
          await hashRows(checkpointRows(before.diagnoses)) !== expectedHash || !await requestReadOnlyValidation(documentId)) return false;
      if ((await getPending()).length) return false;
      const after = await readOnChart(documentId);
      return after.status === "read" && after.revision === before.revision &&
        snapshot(after.documents) === snapshot(startingDocuments) &&
        await hashRows(checkpointRows(after.diagnoses)) === expectedHash;
    }

    async function verifyExistingAfterLostSave(attempt: Attempt) {
      const documents = await listDocuments();
      const active = documents.filter(row => row.status === "In Progress");
      if (active.length !== 1) return;
      const [{ documentId }] = active;
      if (snapshot(documents.filter(row => row.documentId !== documentId)) === attempt.baseline &&
          !(await getPending()).length && await validateExistingDraft(documentId, documents)) {
        // A verified existing result satisfies the input without transferring ownership of the draft.
        return { status: "already_filed" as const, clientId, documentId };
      }
    }

    type PendingItem = Awaited<ReturnType<typeof getPending>>[number];

    function matchesPendingIdentity(item: PendingItem, attempt: Attempt) {
      return item.id === attempt.pendingId && item.screen === "978" && item.client === clientId &&
        item.selectedClient === clientId && item.documentId === "0" && !attempt.documentId;
    }

    async function verifyPending(item: PendingItem, token: string, expectedHash: string) {
      if (item.token !== token || item.screen !== "978" || item.client !== clientId || item.selectedClient !== clientId) {
        throw new Error("The pending item does not match the filing reference.");
      }
      const { diagnoses } = await readSmartCareDiagnosisEditor(context, clientId, item.documentId, { pendingId: item.id, trace });
      if (await hashRows(checkpointRows(diagnoses)) !== expectedHash) {
        throw new Error("The pending item's ordered diagnosis rows differ from the recorded rows.");
      }
    }

    async function discardPending(item: PendingItem, token: string, expectedHash: string) {
      await verifyPending(item, token, expectedHash);
      await post(pendingPath, { FunctionName: "DeleteUnsavedChangesById" }, { UnsavedChangeId: item.id });
    }

    async function amendmentCatalog(rows: CheckpointRow[]) {
      const prepared = await smartCarePrepare({ input: {
        clientId, diagnoses: rows.map(([icd10, type, severity]) => ({ icd10, type, severity })),
      } }, trace);
      if (prepared.status !== "prepared") throw new Error("The original diagnosis mappings could not be verified for restoration.");
      return prepared.mappings;
    }

    async function readAmendmentDraft(attempt: Attempt) {
      const read = await readOnChart(attempt.documentId);
      if (read.status !== "read" || !read.revision || read.document.version !== attempt.documentVersion ||
          snapshot(read.documents.filter(row => row.documentId !== attempt.documentId)) !== attempt.baseline) {
        throw new Error("The saved draft or the rest of the chart changed during correction.");
      }
      return read;
    }

    async function advanceAmendment(
      attempt: Attempt, originalCatalog: Map<string, SmartCareCatalogMapping>,
    ): Promise<SmartCareFilingResult> {
      const documentId = attempt.documentId!;
      let amendment = attempt.amendment!;
      const rowsHash = await hashRows(amendment.rows);
      const pending = await getPending();
      const [item] = pending;
      const otherDocuments = (await listDocuments()).filter(row => row.documentId !== documentId);
      if (snapshot(otherDocuments) !== attempt.baseline) {
        throw new Error("The rest of the chart changed during correction.");
      }
      if (pending.length && (pending.length !== 1 || item.documentId !== documentId || item.token !== amendment.token ||
          (amendment.pendingId && amendment.pendingId !== item.id))) {
        throw new Error("SmartCare has pending work that cannot be attributed to this correction.");
      }
      const record = (next: Amendment) => {
        attempt = writeAttempt({ ...attempt, amendment: next });
        amendment = next;
      };
      if (!item && amendment.phase === "staging") {
        trace?.moveTo("stage");
        // The editor read also opens the intended draft in SmartCare's server-side page history.
        const { metadata, diagnoses: stored } = await readSmartCareDiagnosisEditor(context, clientId, documentId, { trace });
        const xml = new DOMParser().parseFromString(metadata.PageDataSetXml, "application/xml").documentElement;
        const versionId = xml.querySelector("DocumentVersions > DocumentVersionId")?.textContent ?? "";
        const authorId = xml.querySelector("Documents > AuthorId")?.textContent ?? "";
        const author = metadata.ObjectDocumentInformation?.Author;
        if (smartCareDraftRevision(metadata.PageDataSetXml, documentId) !== amendment.revision ||
            await hashRows(checkpointRows(stored)) !== amendment.beforeHash || !/^[1-9]\d*$/.test(versionId) ||
            !/^[1-9]\d*$/.test(authorId) || typeof author !== "string" || !author || author.includes("^")) {
          throw new Error("SmartCare's saved draft changed before staging the correction.");
        }
        const rows = amendment.rows.map(([icd10, type, severity]) => ({ icd10, type, severity }));
        await stageRows(xml, rows, amendment.restoring ? originalCatalog : mappings, versionId);
        record({ ...amendment, phase: "autosave" });
        await autosaveDraft(xml, amendment.token, text => {
          const receipt = JSON.parse(text);
          const pendingId = String(receipt.UnsavedChangeId);
          if (/^[1-9]\d*$/.test(pendingId)) record({ ...amendment, pendingId });
          if (receipt.Error || receipt.DSXmlMergeError) throw new Error("SmartCare did not confirm the staged correction.");
        });
        return advanceAmendment(attempt, originalCatalog);
      }
      if (item && amendment.phase === "autosave") {
        const { metadata, diagnoses: staged } = await readSmartCareDiagnosisEditor(
          context, clientId, documentId, { pendingId: item.id, trace },
        );
        const xml = new DOMParser().parseFromString(metadata.PageDataSetXml, "application/xml");
        const authorId = xml.querySelector("Documents > AuthorId")?.textContent ?? "";
        const author = metadata.ObjectDocumentInformation?.Author;
        if (item.screen !== "978" || item.client !== clientId || item.selectedClient !== clientId ||
            metadata.UnsavedConcurrency !== "False" ||
            metadata.ObjectDocumentInformation?.CurrentVersionStatusName !== "In Progress" ||
            smartCareDraftRevision(metadata.PageDataSetXml, documentId) !== amendment.revision ||
            await hashRows(checkpointRows(staged)) !== rowsHash || !/^[1-9]\d*$/.test(authorId) ||
            typeof author !== "string" || !author || author.includes("^")) {
          throw new Error("The pending correction no longer matches the recorded draft and ordered rows.");
        }
        trace?.moveTo("save");
        record({ ...amendment, phase: "save", pendingId: item.id });
        await saveDraft(documentId, item.id, authorId, author, text => {
          const saved = pageResponse(text);
          if (String(saved.ClientId) !== clientId || String(saved.ObjectDocumentInformation?.DocumentId) !== documentId ||
              saved.ObjectDocumentInformation?.CurrentVersionStatusName !== "In Progress") return;
          const reports = [saved.ValidationInfoHTML, saved.WarningInfoHTML, saved.ErrorInfo, saved.ErrorHTML];
          const validated = reports.every(value => value === "");
          const savedRevision = smartCareDraftRevision(saved.PageDataSetXml, documentId);
          if (savedRevision && (validated || reports.some(value => typeof value === "string" && !!value))) {
            record({ ...amendment, phase: validated ? "validated" : "rejected", savedRevision });
          }
        });
        return advanceAmendment(attempt, originalCatalog);
      }
      if (item || amendment.phase === "autosave") {
        throw new Error("The correction's pending work or save outcome could not be confirmed.");
      }

      trace?.moveTo("verify");
      const read = await readAmendmentDraft(attempt);
      const storedHash = await hashRows(checkpointRows(read.diagnoses));
      if ((await getPending()).length) throw new Error("SmartCare has pending work after saving the correction.");
      if (amendment.savedRevision && read.revision !== amendment.savedRevision) {
        throw new Error("The saved draft changed after SmartCare acknowledged the correction.");
      }
      if (amendment.phase === "rejected" && !amendment.restoring) {
        if (storedHash === attempt.inputHash) {
          writeAttempt({ ...attempt, amendment: undefined, documentRevision: read.revision });
          return { status: "filing_failed", clientId, reason: "SmartCare rejected the correction and preserved the original rows." };
        }
        if (storedHash !== rowsHash) throw new Error("The saved rows differ from the rejected correction. Review the draft.");
        trace?.moveTo("recovery");
        record({ rows: attempt.diagnosisRows!, revision: read.revision!, beforeHash: rowsHash,
          token: crypto.randomUUID(), phase: "staging", restoring: true });
        return advanceAmendment(attempt, originalCatalog);
      }
      if (storedHash !== rowsHash || (amendment.phase !== "validated" &&
          !await validateExistingDraft(documentId, read.documents, rowsHash))) {
        throw new Error("SmartCare did not confirm the saved and validated correction.");
      }
      const checked = await readAmendmentDraft(attempt);
      if (checked.revision !== read.revision || await hashRows(checkpointRows(checked.diagnoses)) !== rowsHash) {
        throw new Error("The saved draft changed during correction verification.");
      }
      const verified = writeAttempt({ ...attempt, amendment: undefined, inputHash: rowsHash, diagnosisRows: amendment.rows,
        documentVersion: checked.document.version, documentRevision: checked.revision });
      if (amendment.restoring) {
        return { status: "filing_failed", clientId, reason: "SmartCare rejected the correction. The original rows were restored on the same draft." };
      }
      if (rowsHash !== inputHash) return correctVerifiedDraft(verified);
      return { status: "filed", clientId, documentId };
    }

    async function correctVerifiedDraft(attempt: Attempt): Promise<SmartCareFilingResult> {
      let verifiedRows: SmartCareStoredDiagnosis[] | undefined;
      try {
        if (!attempt.amendment) {
          const read = await verifyOwnedDraft(attempt);
          verifiedRows = read.diagnoses;
          if ((await getPending()).length) throw new Error("SmartCare has unresolved pending work.");
          if (!read.revision) {
            throw new Error("SmartCare did not return the stored draft revision needed to verify a correction.");
          }
          const original = checkpointRows(read.diagnoses);
          const originalCatalog = await amendmentCatalog(original);
          await warnAboutCheckpoint(attempt, verifiedRows);
          attempt = writeAttempt({ ...attempt, diagnosisRows: original, documentVersion: read.document.version, amendment: {
            rows: diagnosisRows, revision: read.revision, beforeHash: attempt.inputHash,
            token: crypto.randomUUID(), phase: "staging",
          } });
          return await advanceAmendment(attempt, originalCatalog);
        }
        const amendment = attempt.amendment;
        if (await hashRows(attempt.diagnosisRows!) !== attempt.inputHash ||
            (amendment.restoring && await hashRows(amendment.rows) !== attempt.inputHash)) {
          throw new Error("The original rows in the correction checkpoint could not be verified.");
        }
        if (amendment.phase === "staging" && !amendment.restoring && await hashRows(amendment.rows) !== inputHash) {
          attempt = writeAttempt({ ...attempt, amendment: { ...amendment, rows: diagnosisRows, token: crypto.randomUUID() } });
        }
        return await advanceAmendment(attempt, await amendmentCatalog(attempt.diagnosisRows!));
      } catch (error) {
        if (attempt.amendment) return recoveryResult(attempt, error);
        if (error instanceof SmartCareContextError) throw error;
        await warnAboutCheckpoint(attempt, verifiedRows);
        return { status: "draft_conflict", clientId, documentIds: attempt.documentId ? [attempt.documentId] : [],
          reason: error instanceof Error ? error.message : "The correction could not be confirmed." };
      }
    }

    async function describeUnconfirmedWrite(attempt: Attempt) {
      const reason = attempt.awaiting === "autosave"
        ? "The autosave outcome is unconfirmed. The filing has no verified SmartCare pending item ID. Review Unsaved Changes."
        : "The save request was sent without a confirmed outcome. Review Documents and Unsaved Changes. " +
          "Reusing a draft requires SmartCare evidence linking the saved document to this filing attempt.";
      try {
        const baseline: [string, string, string][] = JSON.parse(attempt.baseline);
        const documents = await listDocuments();
        const changed = documents.filter(row => !baseline.some(([id, status, version]) =>
          id === row.documentId && status === row.status && version === row.version));
        const saved = changed.map(row => `${row.documentId} (${row.status}, version ${row.version})`).join(", ");
        const pending = (await getPending()).filter(item => item.client === clientId).map(item => item.id).join(", ");
        return `${reason} New or changed Diagnosis Document entries: ${saved || "none"}.` +
          ` Unsaved Changes items on this chart: ${pending || "none"}. These observations are for operator review.`;
      } catch (error) {
        const detail = error instanceof SmartCareContextError ? error.message : "SmartCare's current saved and pending state could not be confirmed.";
        return `${reason} ${detail}`;
      }
    }

    async function restore(attempt: Attempt, discardedPendingId?: string) {
      trace?.moveTo("recovery");
      if (attempt.awaiting === "autosave" && attempt.autosaveToken) {
        const pending = await getPending();
        const [item] = pending;
        if (pending.length === 1 && item.documentId === "0" && item.token === attempt.autosaveToken &&
            snapshot(await listDocuments()) === attempt.baseline) {
          await verifyPending(item, attempt.autosaveToken, attempt.inputHash);
          attempt = writeAttempt({ ...attempt, pendingId: item.id, awaiting: undefined });
        }
      }
      if (attempt.awaiting) throw new Error(await describeUnconfirmedWrite(attempt));
      const current = await listDocuments();
      const withoutOwned = current.filter(row => row.documentId !== attempt.documentId);
      if (snapshot(withoutOwned) !== attempt.baseline) throw new Error("The chart differs from the recorded starting state.");
      const owned = current.find(row => row.documentId === attempt.documentId);
      if (attempt.documentId && !owned && !attempt.restoring) {
        throw new Error("The recorded draft is missing from the Documents list.");
      }
      if (owned) await verifyOwnedDraft(attempt);
      const pending = await getPending();
      const item = pending[0];
      if (item) {
        if (pending.length === 1 && matchesPendingIdentity(item, attempt)) {
          if (!attempt.autosaveToken || item.token !== attempt.autosaveToken) {
            throw new PendingReview(item.id,
              `Unsaved Changes identifies pending item ${item.id}, but its contents or version could not be confirmed. Review the item before discarding it.`);
          }
          writeAttempt({ ...attempt, restoring: true });
          await discardPending(item, attempt.autosaveToken, attempt.inputHash);
        } else {
          throw new Error("The pending work cannot be attributed safely to this filing.");
        }
      }
      if (!item && attempt.pendingId && !attempt.documentId && !attempt.restoring && !attempt.saveRejected &&
          attempt.pendingId !== discardedPendingId) {
        throw new PendingReview(attempt.pendingId,
          "The recorded autosave is missing from Unsaved Changes. Confirm its discard only if you reviewed and discarded it in SmartCare.");
      }
      if (owned) {
        // Recheck the draft and the other documents after reading pending work.
        const { documents } = await verifyOwnedDraft(attempt);
        if (snapshot(documents.filter(row => row.documentId !== owned.documentId)) !== attempt.baseline) {
          throw new Error("The chart differs from the recorded starting state.");
        }
        attempt.restoring = true;
        writeAttempt(attempt);
        await post(documentPath, documentQuery, {
          action: "deletedocument", ajaxRequest: "true", historyId,
          requestParametersValues: `documentId=${owned.documentId}^UnsavedChangeId=0^DocumentNavigationId=0^DocumentNavigationName=Diagnosis Document`,
        });
      }
      if (snapshot(await listDocuments()) !== attempt.baseline || (await getPending()).length) {
        throw new Error("SmartCare did not confirm restoration of the starting state.");
      }
      localStorage.removeItem(key);
    }

    async function warnAboutCheckpoint(attempt: Attempt, verifiedRows?: SmartCareStoredDiagnosis[]) {
      const recorded = attempt.diagnosisRows;
      const previous = recorded && await hashRows(recorded) === attempt.inputHash
        ? recorded
        : verifiedRows && checkpointRows(verifiedRows);
      assertContext();
      const showWarning = options?.onCheckpointWarning ?? showCheckpointWarning;
      showWarning(clientId, previous ? describeDiagnosisChanges(previous, diagnosisRows) : [
        "This checkpoint has no verified row details. The diagnoses that changed cannot be identified.",
      ]);
    }

    assertContext();
    let prior: Attempt | undefined;
    try {
      const recorded = localStorage.getItem(key);
      if (recorded !== null) prior = parseAttempt(recorded);
    } catch {
      return {
        status: "recovery_required", clientId,
        reason: "The browser could not read a valid filing checkpoint. Review Documents and Unsaved Changes.",
      };
    }
    if (prior) {
      const inputChanged = prior.inputHash !== inputHash;
      if (prior.amendment || (prior.finished && inputChanged)) return correctVerifiedDraft(prior);
      try {
        if (inputChanged) await warnAboutCheckpoint(prior);
        if (prior.awaiting === "save") {
          const existing = await verifyExistingAfterLostSave(prior);
          if (existing) return existing;
        }
        if (prior.validationPassed && prior.documentId && !prior.restoring && !inputChanged) {
          const verified = await verifyCompletedFiling(prior);
          writeAttempt({ ...prior, documentVersion: verified.version, documentRevision: verified.revision, finished: true });
          return { status: "already_filed", clientId, documentId: prior.documentId };
        }
        await restore(prior, options?.confirmedDiscardedPendingId);
        trace?.moveTo("check_chart");
      } catch (error) {
        return recoveryResult(prior, error);
      }
    }

    const existing = await listDocuments();
    const draft = await smartCareInspectDrafts(input, existing, trace);
    if (draft.status !== "no_draft" && draft.status !== "matching_draft") return draft;
    const pendingBeforeFiling = await getPending();
    if (draft.status === "matching_draft") {
      if (!pendingBeforeFiling.length && await validateExistingDraft(draft.documentId, existing)) {
        return { status: "already_filed", clientId, documentId: draft.documentId };
      }
      const reason = "Unsigned validation evidence for the matching draft's stored version is unavailable.";
      return {
        status: "filing_blocked", clientId, matchingDocumentId: draft.documentId,
        reason: pendingBeforeFiling.length ? `${reason} SmartCare also has pending work that needs review.` : reason,
      };
    }
    if (pendingBeforeFiling.length) {
      return { status: "filing_blocked", clientId, reason: "SmartCare already has pending work that needs review." };
    }

    let attempt = writeAttempt({ baseline: snapshot(existing), inputHash, diagnosisRows });
    try {
      trace?.moveTo("stage");
      const fresh = pageResponse(await post(documentPath, documentQuery, {
        action: "new", ajaxRequest: "true", historyId,
        requestParametersValues: "NoteType=0^DocumentNavigationId=0^DocumentNavigationName=Diagnosis Document^CDAGProgramId=0",
      }));
      const info = fresh.ObjectDocumentInformation;
      const author = info?.Author;
      const original = new DOMParser().parseFromString(fresh.PageDataSetXml, "application/xml").documentElement;
      const authorId = original.querySelector("Documents > AuthorId")?.textContent;
      if (String(fresh.ClientId) !== clientId || Number(info?.DocumentId) !== 0 || original.localName !== "DataSetDocumentMaster" ||
          !authorId || !/^\d+$/.test(authorId) || typeof author !== "string" || !author || author.includes("^")) {
        throw new Error("SmartCare did not confirm the new draft and author for the selected chart.");
      }

      await stageRows(original, diagnoses, mappings);
      const autosaveToken = crypto.randomUUID();
      attempt = writeAttempt({ ...attempt, awaiting: "autosave", autosaveToken });
      await autosaveDraft(original, autosaveToken, text => {
        const staged = JSON.parse(text);
        if (/^[1-9]\d*$/.test(String(staged.UnsavedChangeId))) {
          attempt = writeAttempt({ ...attempt, pendingId: String(staged.UnsavedChangeId), awaiting: undefined });
        }
        if (!attempt.pendingId || staged.Error || staged.DSXmlMergeError) throw new Error("SmartCare did not confirm the pending draft.");
      });
      const pending = await getPending();
      if (pending.length !== 1 || !matchesPendingIdentity(pending[0], attempt)) {
        throw new Error("The staged draft could not be confirmed in the pending list.");
      }
      if (pending[0].token) await verifyPending(pending[0], autosaveToken, inputHash);

      trace?.moveTo("save");
      attempt = writeAttempt({ ...attempt, awaiting: "save" });
      let reports: unknown[] = [];
      await saveDraft("0", pending[0].id, authorId, author, text => {
        const saved = pageResponse(text);
        const documentId = String(saved.ObjectDocumentInformation?.DocumentId ?? "");
        reports = [saved.ValidationInfoHTML, saved.WarningInfoHTML, saved.ErrorInfo, saved.ErrorHTML];
        if (String(saved.ClientId) !== clientId) return;
        if (/^[1-9]\d*$/.test(documentId) && !existing.some(row => row.documentId === documentId)) {
          const validationPassed = saved.ObjectDocumentInformation?.CurrentVersionStatusName === "In Progress" &&
            reports.every(value => value === "");
          attempt = writeAttempt({ ...attempt, documentId, validationPassed, awaiting: undefined,
            documentRevision: smartCareDraftRevision(saved.PageDataSetXml, documentId) });
        } else if (documentId === "0" &&
            [saved.ValidationInfoHTML, saved.ErrorInfo, saved.ErrorHTML].some(value => typeof value === "string" && value.length > 0)) {
          attempt = writeAttempt({ ...attempt, saveRejected: true, awaiting: undefined });
        }
      });
      if (!attempt.documentId || !attempt.validationPassed) {
        const messages = reports
          .filter((value): value is string => typeof value === "string" && value.length > 0)
          .map(value => new DOMParser().parseFromString(value, "text/html").body.textContent?.replace(/\s+/g, " ").trim())
          .filter(Boolean);
        const detail = [...new Set(messages)].join(" ").slice(0, 450);
        throw new Error(detail ? `SmartCare did not establish successful unsigned validation. ${detail}` :
          "SmartCare did not establish successful unsigned validation.");
      }
      const verified = await verifyCompletedFiling(attempt);
      writeAttempt({ ...attempt, documentVersion: verified.version, documentRevision: verified.revision, finished: true });
      return { status: "filed", clientId, documentId: attempt.documentId };
    } catch (error) {
      if (error instanceof SmartCareContextError || error instanceof CheckpointWriteError || attempt.validationPassed) {
        return recoveryResult(attempt, error);
      }
      try {
        await restore(attempt);
        return { status: "filing_failed", clientId, reason: error instanceof Error ? error.message : "The filing failed and the starting state was restored." };
      } catch (restoreError) {
        return recoveryResult(attempt, restoreError);
      }
    }

    function recoveryResult(attempt: Attempt, error: unknown): SmartCareFilingResult {
      return {
        status: "recovery_required", clientId, documentId: attempt.documentId,
        ...(error instanceof PendingReview ? { pendingReviewId: error.pendingId } : {}),
        reason: error instanceof Error ? error.message : "The filing state could not be confirmed.",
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

  async function hashRows(rows: readonly CheckpointRow[]) {
    const data = JSON.stringify(rows);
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

  function pageResponse(html: string) {
    const page = new DOMParser().parseFromString(html, "text/html");
    const field = page.querySelector<HTMLInputElement>('input[id$="_HiddenFieldPageResponse"]');
    const value = field?.value.match(/^##STARTPAGERESPONSEVALUE##([\s\S]+)##ENDPAGERESPONSEVALUE##$/);
    if (!value) throw new Error("SmartCare did not return the expected document metadata.");
    return JSON.parse(value[1]);
  }

  function namespaces() {
    return { _xmlns: documentNamespace, "_xmlns:xsi": schemaInstance };
  }

  function diagnosisXml(row: SmartCareDiagnosisInput, mapping: SmartCareCatalogMapping, order: number, versionId: string) {
    const xml = document.implementation.createDocument(null, "MainDataSet");
    xml.documentElement.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:xsi", schemaInstance);
    const diagnosis = xml.createElement("DocumentDiagnosisCodes");
    const fields = {
      ICD10Code: row.icd10, ICD9Code: null, ICD10CodeId: mapping.ICD10CodeId, SNOMEDCODE: mapping.SNOMEDCTCode,
      SNOMEDCTCodeId: mapping.SNOMEDCTCodeId, SNOMEDCTDescription: mapping.SNOMEDCTDescription, DSMDescription: mapping.DSMDescription,
      RuleOut: "N", RuleOutText: null, DiagnosisType: smartCareDiagnosisTypes.get(row.type), Specifier: null,
      Severity: smartCareDiagnosisSeverities.get(row.severity ?? ""), Source: null, Remission: null, DiagnosisOrder: order, Billable: mapping.Billable,
      Comments: null, PushToClientClinicalProblem: "N", ProgramId: -1, SUD: "N", DocumentDiagnosisCodeId: null,
      DocumentVersionId: versionId, DiagnosisTypeText: row.type, SeverityText: row.severity || null, RemissionText: null, ProgramIdText: " ",
    };
    for (const [name, value] of Object.entries(fields)) {
      const element = xml.createElement(name);
      if (value == null) element.setAttributeNS(schemaInstance, "xsi:nil", "true");
      else element.textContent = String(value);
      diagnosis.appendChild(element);
    }
    xml.documentElement.appendChild(diagnosis);
    return new XMLSerializer().serializeToString(xml);
  }
})();
