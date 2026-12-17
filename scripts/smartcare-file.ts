type SmartCareFilingResult = SmartCarePreflightResult
  | { status: "filed" | "already_filed"; clientId: string; documentId: string }
  | { status: "filing_failed" | "recovery_required"; clientId: string; documentId?: string; reason: string };

declare var smartCareFile: (file?: Blob) => Promise<SmartCareFilingResult>;
declare var ApplicationLoggedInUserID: number | string | undefined;

(() => {
  const documentPath = "BasePages/Documents.aspx";
  const documentQuery = { scId: "978", isExternalURL: "false", isPopUp: "False" };
  const pendingPath = "AjaxUnSavedChanges.aspx";
  const documentNamespace = "http://tempuri.org/DataSetDocumentMaster.xsd";
  const schemaInstance = "http://www.w3.org/2001/XMLSchema-instance";
  const initialDocumentVersion = "1";
  const types = new Map([["Primary", 140], ["Additional", 142], ["Provisional", 141]]);
  const severities = new Map([["Low", 150], ["Medium", 151], ["High", 152]]);

  type Attempt = {
    baseline: string;
    inputHash: string;
    pendingId?: string;
    documentId?: string;
    documentVersion?: string;
    restoring?: boolean;
    awaiting?: "autosave" | "save";
    saveRejected?: boolean;
    validationPassed?: boolean;
    finished?: boolean;
  };

  class ContextChanged extends Error {}

  function filingContext() {
    return {
      timestamp: document.querySelector<HTMLInputElement>("#BrowserWindowTimeStamp")?.value,
      historyId: String(globalThis.CurrentHistoryId ?? ""),
      bannerTab: String(globalThis.globalBannerTabIndex ?? ""),
      operator: String(globalThis.ApplicationLoggedInUserID ?? ""),
    };
  }

  globalThis.smartCareFile = async function smartCareFile(file) {
    if (typeof globalThis.smartCarePrepare !== "function") {
      return { status: "preflight_failed", reason: "Load the SmartCare readback and preflight scripts before the filing script." };
    }
    const context = filingContext();
    const input = await smartCarePrepare(file);
    if (input.status !== "prepared") return input;
    try {
      if (!navigator.locks) throw new Error("This browser cannot guard against concurrent filing attempts.");
      return await navigator.locks.request(`smartcare-filing:${input.clientId}`, { ifAvailable: true }, async lock => {
        if (!lock) return { status: "preflight_failed", reason: "Another filing is running for this chart in this browser." };
        return fileOnChart(input, context);
      });
    } catch (error) {
      if (error instanceof ContextChanged) return { status: "session_unavailable", clientId: input.clientId, reason: error.message };
      return { status: "preflight_failed", reason: error instanceof Error ? error.message : "The filing could not start." };
    }
  };

  async function fileOnChart(input: SmartCarePreparedInput, context: ReturnType<typeof filingContext>): Promise<SmartCareFilingResult> {
    const { clientId, diagnoses, mappings } = input;
    const { timestamp, historyId, bannerTab, operator } = context;
    const key = `psyrin:filing:v1:${operator}:${clientId}`;
    const base = new URL("../", location.href);
    const inputHash = await hashRows(diagnoses);

    function assertContext() {
      const current = filingContext();
      if (!timestamp || !/^\d+$/.test(operator) || !/^\d+$/.test(historyId) || !/^\d+$/.test(bannerTab) ||
          String(globalThis.ClientID) !== clientId || current.historyId !== historyId || current.bannerTab !== bannerTab ||
          current.operator !== operator || current.timestamp !== timestamp) {
        throw new ContextChanged("The SmartCare session, chart, or active page changed.");
      }
    }

    async function post(path: string, query: Record<string, string>, body: Record<string, string> = {}) {
      assertContext();
      const url = new URL(path, base);
      url.search = new URLSearchParams(query).toString();
      const response = await fetch(url, {
        method: "POST", credentials: "same-origin", headers: { "X-Requested-With": "XMLHttpRequest" },
        body: new URLSearchParams(body), signal: AbortSignal.timeout(15000),
      });
      const html = await response.text();
      assertContext();
      if (response.redirected || response.status === 401 || response.status === 403 ||
          /there may be another session that is active/i.test(html) || (/Enter Username/.test(html) && /Enter Password/.test(html))) {
        throw new ContextChanged("SmartCare returned a sign-in or active-session warning.");
      }
      if (!response.ok) throw new Error(`SmartCare returned HTTP ${response.status}.`);
      return html;
    }

    async function readOnChart(documentId?: string) {
      assertContext();
      const result = await smartCareReadback({ clientId, documentId, allDates: true });
      assertContext();
      if (result.status === "session_unavailable" || result.status === "wrong_client") {
        throw new ContextChanged(result.reason);
      }
      return result;
    }

    async function listDocuments() {
      const listed = await readOnChart();
      if (listed.status !== "listed") throw new Error("The full SmartCare Documents list could not be confirmed.");
      return listed.documents;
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
        const match = handler.match(/^OpenUnsavedChangesDocument\(\s*\d+,\s*(\d+),\s*unescape\('[^']*'\),\s*\d+,\s*unescape\('[^']*'\),\s*(\d+),\s*(\d+),\s*(\d+),\s*unescape\('[^']*'\),\s*\d+,\s*(\d+),/);
        if (!match) throw new Error("SmartCare returned an unrecognized pending item.");
        return { screen: match[1], client: match[2], selectedClient: match[3], documentId: match[4], id: match[5] };
      });
    }

    function writeAttempt(attempt: Attempt) {
      localStorage.setItem(key, JSON.stringify(attempt));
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
      if (await hashRows(read.diagnoses) !== attempt.inputHash) {
        throw new Error("The filing-owned draft's ordered diagnosis rows differ from the recorded rows.");
      }
      return read.document;
    }

    type PendingItem = Awaited<ReturnType<typeof getPending>>[number];

    function isOwnedPending(item: PendingItem, attempt: Attempt) {
      return item.id === attempt.pendingId && item.screen === "978" && item.client === clientId &&
        item.selectedClient === clientId && item.documentId === "0" && !attempt.documentId;
    }

    async function restore(attempt: Attempt) {
      if (attempt.awaiting === "autosave") {
        throw new Error("The autosave outcome is unconfirmed. The filing has no verified SmartCare pending item ID. Review Unsaved Changes.");
      }
      if (attempt.awaiting === "save") {
        throw new Error("The save request was sent without a confirmed outcome. Review Documents and Unsaved Changes. " +
          "Reusing a draft requires SmartCare evidence linking the saved document to this filing attempt.");
      }
      if (attempt.awaiting) throw new Error(`The ${attempt.awaiting} request was sent without a confirmed outcome. Operator review is required.`);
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
      if (item && (pending.length !== 1 || !isOwnedPending(item, attempt))) {
        throw new Error("The pending work cannot be attributed safely to this filing.");
      }
      if (!item && attempt.pendingId && !attempt.documentId && !attempt.restoring && !attempt.saveRejected) {
        throw new Error("The recorded autosave is missing from Unsaved Changes.");
      }
      if (item || owned) {
        attempt.restoring = true;
        writeAttempt(attempt);
      }
      if (item) {
        await post(pendingPath, { FunctionName: "DeleteUnsavedChangesById" }, { UnsavedChangeId: item.id });
      }
      if (owned) {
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

    assertContext();
    const recorded = localStorage.getItem(key);
    const prior: Attempt | undefined = recorded ? JSON.parse(recorded) : undefined;
    if (prior) {
      if (prior.finished && prior.inputHash !== inputHash) {
        let reason = "Changing a verified filing requires direct HTTP proof of a saved in-place correction and restoration of the original draft.";
        try {
          await verifyOwnedDraft(prior);
          if ((await getPending()).length) reason = "SmartCare has unresolved pending work.";
        } catch (error) {
          if (error instanceof ContextChanged) throw error;
          reason = error instanceof Error ? error.message : "The saved filing or Unsaved Changes could not be confirmed.";
        }
        return {
          status: "draft_conflict", clientId, documentIds: prior.documentId ? [prior.documentId] : [], reason,
        };
      }
      try {
        if (prior.validationPassed && prior.documentId && !prior.restoring && prior.inputHash === inputHash) {
          const verified = await verifyOwnedDraft(prior);
          if ((await getPending()).length) throw new Error("SmartCare has unresolved pending work.");
          writeAttempt({ ...prior, documentVersion: verified.version, finished: true });
          return { status: "already_filed", clientId, documentId: prior.documentId };
        }
        await restore(prior);
      } catch (error) {
        return recoveryResult(prior, error);
      }
    }

    const existing = await listDocuments();
    const draft = await smartCareInspectDrafts(input, existing);
    if (draft.status !== "no_draft" && draft.status !== "matching_draft") return draft;
    const pendingBeforeFiling = await getPending();
    if (draft.status === "matching_draft") {
      const reason = "Unsigned validation evidence for the matching draft's stored version is unavailable.";
      return {
        status: "filing_blocked", clientId, matchingDocumentId: draft.documentId,
        reason: pendingBeforeFiling.length ? `${reason} SmartCare also has pending work that needs review.` : reason,
      };
    }
    if (pendingBeforeFiling.length) {
      return { status: "filing_blocked", clientId, reason: "SmartCare already has pending work that needs review." };
    }

    const attempt: Attempt = { baseline: snapshot(existing), inputHash };
    writeAttempt(attempt);
    try {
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

      for (const carried of original.querySelectorAll("DocumentDiagnosisCodes")) {
        const rowId = carried.querySelector("DocumentDiagnosisCodeId")?.textContent ?? "";
        if (!/^-[1-9]\d*$/.test(rowId) || carried.querySelector("DocumentVersionId")?.textContent !== "-1") {
          throw new Error("The copied diagnosis could not be identified as a row in the new draft.");
        }
        const removed = await post("BasePages/Detail.aspx", documentQuery, {
          action: "DeleteCustomGrid", UCName: "/ICD10Diagnosis/Documents/ICDTenDiagnosis.ascx", parentChildUcName: "CustomGrid",
          PrimaryKey: "DocumentDiagnosisCodeId", PrimaryKeyValue: rowId, TabIndex: "0", dataGridID: "CustomGrid", historyId,
          gridSourceFilter: "IsNull(RecordDeleted,'N')<>'Y'", FormSectionGroupId: "", DFACommonControlId: "",
        });
        if (pageResponse(removed).ErrorInfo) throw new Error("SmartCare rejected removal of a copied row from the new draft.");
        carried.remove();
      }

      for (const [index, row] of diagnoses.entries()) {
        const mapping = mappings.get(row.icd10);
        if (!mapping) throw new Error(`The SmartCare mapping for ${row.icd10} was lost.`);
        const inserted = await post("BasePages/Detail.aspx", documentQuery, {
          action: "InsertCustomGrid", ajaxRequest: "true", UCName: "/ICD10Diagnosis/Documents/ICDTenDiagnosis.ascx",
          parentChildUcName: "CustomGrid", xmlstring: diagnosisXml(row, mapping, index + 1),
          PrimaryKey: "DocumentDiagnosisCodeId", PrimaryKeyValue: "", GridDivName: "InsertGrid", dataGridID: "undefined",
          gridSourceFilter: "", TabIndex: "0", CurrentBannerTabIndex: bannerTab, historyId, gridSortOrder: "", FormSectionGroupId: "",
        });
        if (pageResponse(inserted).ErrorInfo || !inserted.includes(row.icd10)) {
          throw new Error(`SmartCare did not confirm the staged diagnosis ${row.icd10}.`);
        }
      }

      const tables = Object.fromEntries([...original.children].map(table => [table.localName,
        Object.fromEntries([...table.children].map(field => [field.localName, field.textContent]))]));
      attempt.awaiting = "autosave";
      writeAttempt(attempt);
      const staged = JSON.parse(await post(pendingPath, { scId: "978", FunctionName: "Autosave", KeyFieldValue: "0" }, {
        UnsavedChangesXML: JSON.stringify({ DataSetDocumentMaster: { ...tables, ...namespaces() } }),
        UnsavedChangeId: "0", TableList: "DocumentDiagnosis,DocumentDiagnosisFactors", callBackFunctionName: "",
        CustomScreenFilters: "", ParentChildXML: "null", CurrentTabId: bannerTab, xml2jsonSuccess: "Y",
      }));
      if (/^[1-9]\d*$/.test(String(staged.UnsavedChangeId))) {
        attempt.pendingId = String(staged.UnsavedChangeId);
        delete attempt.awaiting;
        writeAttempt(attempt);
      }
      if (!attempt.pendingId || staged.Error || staged.DSXmlMergeError) throw new Error("SmartCare did not confirm the pending draft.");
      const pending = await getPending();
      if (pending.length !== 1 || !isOwnedPending(pending[0], attempt)) {
        throw new Error("The staged draft could not be confirmed in the pending list.");
      }

      // Validate uses update for server checks. SmartCare uses a separate action to sign or complete a document.
      attempt.awaiting = "save";
      writeAttempt(attempt);
      const saved = pageResponse(await post(documentPath, documentQuery, {
        action: "update", ajaxRequest: "true", '"': "", TabIndex: "0", historyId,
        xmlString: JSON.stringify({ DataSetDocumentMaster: namespaces() }), BrowserWindowTimeStamp: timestamp ?? "",
        xml2jsonSuccess: "Y", DFATabIndex: "undefined",
        requestParametersValues: [
          `UnsavedChangeId=${attempt.pendingId}`, "documentId=0", "DocumentNavigationId=0", "DocumentNavigationName=Diagnosis Document",
          "IsRecordExistForProxy=0", `newAuhorId=${authorId}`, `newauthorname=${author}`, "associatedNoteScreenId=0",
          "KeyScreenTabName=", "checkForWarnings=1", "ActionSignOrComplete=true",
        ].join("^"),
      }));
      const documentId = String(saved.ObjectDocumentInformation?.DocumentId ?? "");
      const reports = [saved.ValidationInfoHTML, saved.WarningInfoHTML, saved.ErrorInfo, saved.ErrorHTML];
      const validationPassed = saved.ObjectDocumentInformation?.CurrentVersionStatusName === "In Progress" &&
        reports.every(value => value === "");
      if (String(saved.ClientId) === clientId && /^[1-9]\d*$/.test(documentId) && !existing.some(row => row.documentId === documentId)) {
        attempt.documentId = documentId;
        attempt.validationPassed = validationPassed;
        delete attempt.awaiting;
        writeAttempt(attempt);
      } else if (String(saved.ClientId) === clientId && documentId === "0" &&
          [saved.ValidationInfoHTML, saved.ErrorInfo, saved.ErrorHTML].some(value => typeof value === "string" && value.length > 0)) {
        attempt.saveRejected = true;
        delete attempt.awaiting;
        writeAttempt(attempt);
      }
      if (!attempt.documentId || !validationPassed) {
        const messages = reports
          .filter((value): value is string => typeof value === "string" && value.length > 0)
          .map(value => new DOMParser().parseFromString(value, "text/html").body.textContent?.replace(/\s+/g, " ").trim())
          .filter(Boolean);
        const detail = [...new Set(messages)].join(" ").slice(0, 450);
        throw new Error(detail ? `SmartCare did not establish successful unsigned validation. ${detail}` :
          "SmartCare did not establish successful unsigned validation.");
      }
      const verified = await verifyOwnedDraft(attempt);
      if ((await getPending()).length) throw new Error("The saved filing left pending work behind.");
      writeAttempt({ ...attempt, documentVersion: verified.version, finished: true });
      return { status: "filed", clientId, documentId: attempt.documentId };
    } catch (error) {
      if (error instanceof ContextChanged || attempt.validationPassed) return recoveryResult(attempt, error);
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
        reason: error instanceof Error ? error.message : "The filing state could not be confirmed.",
      };
    }
  }

  function snapshot(documents: SmartCareDocument[]) {
    return JSON.stringify(documents.map(row => [row.documentId, row.status, row.version]).sort((a, b) => a[0].localeCompare(b[0])));
  }

  async function hashRows(rows: readonly SmartCareDiagnosisInput[]) {
    const data = JSON.stringify(rows.map(row => [row.icd10, row.type, row.severity ?? ""]));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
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

  function diagnosisXml(row: SmartCareDiagnosisInput, mapping: SmartCareCatalogMapping, order: number) {
    const xml = document.implementation.createDocument(null, "MainDataSet");
    xml.documentElement.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:xsi", schemaInstance);
    const diagnosis = xml.createElement("DocumentDiagnosisCodes");
    const fields = {
      ICD10Code: row.icd10, ICD9Code: null, ICD10CodeId: mapping.ICD10CodeId, SNOMEDCODE: mapping.SNOMEDCTCode,
      SNOMEDCTCodeId: mapping.SNOMEDCTCodeId, SNOMEDCTDescription: mapping.SNOMEDCTDescription, DSMDescription: mapping.DSMDescription,
      RuleOut: "N", RuleOutText: null, DiagnosisType: types.get(row.type), Specifier: null,
      Severity: severities.get(row.severity ?? ""), Source: null, Remission: null, DiagnosisOrder: order, Billable: mapping.Billable,
      Comments: null, PushToClientClinicalProblem: "N", ProgramId: -1, SUD: "N", DocumentDiagnosisCodeId: null,
      DocumentVersionId: -1, DiagnosisTypeText: row.type, SeverityText: row.severity || null, RemissionText: null, ProgramIdText: " ",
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
