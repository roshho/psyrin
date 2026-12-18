interface SmartCareDiagnosisInput {
  icd10: string;
  type: string;
  severity?: string | null;
}

interface SmartCareReadbackInput {
  clientId?: number | string;
  documentId?: number | string | null;
  diagnoses?: readonly SmartCareDiagnosisInput[];
  allDates?: boolean;
}

interface SmartCareDocument {
  documentId: string;
  status: string;
  version: string;
}

type SmartCareStoredDiagnosis = SmartCareDiagnosisInput & { severity: string };

type SmartCareReadbackResult =
  | { status: "invalid_input"; reason: string }
  | SmartCareRequestFailure
  | { status: "listed"; clientId: string; documents: SmartCareDocument[] }
  | { status: "not_in_list_response"; clientId: string; documentId: string; documents: SmartCareDocument[] }
  | { status: "not_in_progress"; clientId: string; document: SmartCareDocument }
  | { status: "read"; clientId: string; document: SmartCareDocument; documents: SmartCareDocument[];
      diagnoses: SmartCareStoredDiagnosis[]; revision?: string }
  | { status: "verified" | "mismatch"; clientId: string; document: SmartCareDocument; diagnoses: SmartCareStoredDiagnosis[] }
  | { status: "readback_failed"; clientId: string; documentId?: string; reason: string };

declare var CurrentClientName: string | undefined;
declare var ClientID: number | string | undefined;
declare var CurrentHistoryId: number | string | undefined;
declare var globalBannerTabIndex: number | string | undefined;
declare var ApplicationLoggedInUserID: number | string | undefined;
declare var smartCareReadback: (input?: SmartCareReadbackInput | null) => Promise<SmartCareReadbackResult>;

type SmartCareRequestFailure = import("./smartcare-api.mjs").SmartCareRequestFailure;
type SmartCareOperation = import("./smartcare-api.mjs").SmartCareOperation;
type SmartCareDocumentsOperation = "documents_list" | "documents_page" | "document_editor";
type SmartCareDocumentsEvidence = Readonly<{
  serverScope: string;
  clinicIdentity: "server_scope" | "metadata";
}>;

var SmartCareContextError = class extends Error {
  constructor(readonly failure: SmartCareRequestFailure) {
    super(failure.reason);
  }
};

var SmartCareResponseError = class extends Error {};

function smartCareContext() {
  return {
    timestamp: document.querySelector<HTMLInputElement>("#BrowserWindowTimeStamp")?.value,
    historyId: String(globalThis.CurrentHistoryId ?? ""),
    bannerTab: String(globalThis.globalBannerTabIndex ?? ""),
    operator: String(globalThis.ApplicationLoggedInUserID ?? ""),
    clientId: String(globalThis.ClientID ?? ""),
    clientName: globalThis.CurrentClientName,
    historyXml: document.querySelector<HTMLInputElement>("#ctl00_hiddenFieldHistoryXML")?.value,
  };
}

type SmartCareDeploymentApproval = Readonly<{
  origin: string;
  applicationBase: string;
  environment: "training";
  clinic: string;
  validUntil: string;
  accounts: Readonly<Record<string, {
    role: string;
    sessionEvidence: string;
    clientIds: readonly string[];
    operationEvidence: Readonly<Partial<{
      [Operation in SmartCareOperation]: Operation extends SmartCareDocumentsOperation ? SmartCareDocumentsEvidence : string;
    }>>;
  }>>;
}>;

type SmartCareOperationContract = Readonly<{
  path: string;
  query?: Record<string, string>;
  action?: string;
  fields: readonly string[];
  effect: "read" | "write";
}>;

type SmartCareRun = ReturnType<typeof startSmartCareRun>;

var startSmartCareRun = (() => {
  // Enrollment requires independent evidence and integration-owner review. See docs/smartcare-request-inventory.md.
  const approvedDeployments: readonly SmartCareDeploymentApproval[] = [];
  const documentsOperations = ["documents_list", "documents_page", "document_editor"] as const;
  const supportedOperations: readonly SmartCareOperation[] = ["catalog_lookup", ...documentsOperations];
  const maxDocumentsPages = 100;
  const icd10Pattern = /^[A-Z][0-9][A-Z0-9](?:\.[A-Z0-9]{1,4})?$/;
  const screenQuery = { scId: "978", isExternalURL: "false", isPopUp: "False" };
  const screenFields = [
    "ajaxRequest", "TabIndex", "historyId", "containerChanged",
    "hiddenFieldApplicationHistoryXML", "CurrentBannerTabIndex", "requestParametersValues",
  ];
  const gridFields = [
    "UCName", "parentChildUcName", "PrimaryKey", "PrimaryKeyValue", "TabIndex", "dataGridID",
    "historyId", "gridSourceFilter", "FormSectionGroupId",
  ];
  const documentFields = ["ajaxRequest", "historyId", "requestParametersValues"];
  const operations: Readonly<Record<SmartCareOperation, SmartCareOperationContract>> = {
    catalog_lookup: {
      path: "/ICD10Diagnosis/GenericHandlers/ICDTenDiagnosisDocumentHandler.ashx",
      fields: ["requestParametersValues"], effect: "read",
    },
    documents_list: {
      path: "/BasePages/List.aspx", query: { isPopUp: "null", scId: "5", isExternalURL: "false" }, action: "",
      fields: [...screenFields, "UCName", "VerboseData"], effect: "read",
    },
    documents_page: {
      path: "/BasePages/List.aspx", query: { isPopUp: "False", scId: "5", isExternalURL: "false" },
      action: "FilterListPageData", fields: [...screenFields, "UCName", "VerboseData"], effect: "read",
    },
    document_editor: {
      path: "/BasePages/Documents.aspx", query: { scId: "978", isExternalURL: "false" }, action: "",
      fields: [...screenFields, "DFATabIndex"], effect: "read",
    },
    pending_editor: {
      path: "/BasePages/Documents.aspx", query: { scId: "978", isExternalURL: "false" }, action: "",
      fields: [...screenFields, "DFATabIndex"], effect: "read",
    },
    pending_list: {
      path: "/AjaxUnSavedChanges.aspx", query: { FunctionName: "GetUnsavedChangesList" },
      fields: [], effect: "read",
    },
    draft_new: {
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "new", fields: documentFields, effect: "write",
    },
    grid_delete: {
      path: "/BasePages/Detail.aspx", query: screenQuery, action: "DeleteCustomGrid",
      fields: [...gridFields, "DFACommonControlId"], effect: "write",
    },
    grid_insert: {
      path: "/BasePages/Detail.aspx", query: screenQuery, action: "InsertCustomGrid",
      fields: [...gridFields, "ajaxRequest", "xmlstring", "GridDivName", "CurrentBannerTabIndex", "gridSortOrder"], effect: "write",
    },
    autosave: {
      path: "/AjaxUnSavedChanges.aspx", query: { scId: "978", FunctionName: "Autosave", KeyFieldValue: "0" },
      fields: ["UnsavedChangesXML", "UnsavedChangeId", "TableList", "callBackFunctionName",
        "CustomScreenFilters", "ParentChildXML", "CurrentTabId", "xml2jsonSuccess"], effect: "write",
    },
    unsigned_save: {
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "update",
      fields: [...documentFields, '"', "TabIndex", "xmlString", "BrowserWindowTimeStamp", "xml2jsonSuccess", "DFATabIndex"],
      effect: "write",
    },
    unsigned_validation: {
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "validatedocument",
      fields: documentFields, effect: "write",
    },
    pending_delete: {
      path: "/AjaxUnSavedChanges.aspx", query: { FunctionName: "DeleteUnsavedChangesById" },
      fields: ["UnsavedChangeId"], effect: "write",
    },
    draft_delete: {
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "deletedocument", fields: documentFields, effect: "write",
    },
  };

  return function startSmartCareRun(phase: SmartCarePhase, trace?: SmartCareTrace) {
    const context = Object.freeze(smartCareContext());
    const runRef = globalThis.crypto?.randomUUID?.();
    const page = new URL(location.href);
    const deployment = approvedDeployments.find(approval =>
      approval.environment === "training" && page.protocol === "https:" && !page.username && !page.password &&
      page.origin === approval.origin &&
      page.pathname === `${approval.applicationBase}/BasePages/Application.aspx`);
    const account = deployment && Object.hasOwn(deployment.accounts, context.operator)
      ? deployment.accounts[context.operator] : undefined;

    function stop(status: SmartCareRequestFailure["status"], operation: SmartCareOperation, reason: string): never {
      throw new SmartCareContextError({ status, operation, phase, reason, ...(runRef ? { runRef } : {}) });
    }

    function assertScope(clientId: string, operation: SmartCareOperation) {
      if (!deployment?.clinic || !(Date.parse(deployment.validUntil) > Date.now()) ||
          location.origin !== page.origin || location.pathname !== page.pathname) {
        stop("scope_denied", operation, "SmartCare deployment scope is unverified.");
      }
      const current = smartCareContext();
      if (!context.timestamp || current.timestamp !== context.timestamp || !/^[1-9]\d*$/.test(context.operator) ||
          current.operator !== context.operator || !/^[1-9]\d*$/.test(context.historyId) || !/^\d+$/.test(context.bannerTab) ||
          !current.historyXml || (isDocumentsOperation(operation) && current.historyXml !== context.historyXml)) {
        stop("session_unavailable", operation, "The SmartCare browser session is unavailable or changed.");
      }
      if (!account?.role || !account.sessionEvidence) {
        stop("scope_denied", operation, "SmartCare operator scope is unverified.");
      }
      if (clientId !== context.clientId || clientId !== current.clientId ||
          current.historyId !== context.historyId || current.bannerTab !== context.bannerTab ||
          typeof context.clientName !== "string" || !context.clientName || context.clientName.includes("^") ||
          current.clientName !== context.clientName) {
        stop("wrong_client", operation, "The open SmartCare chart does not match the requested chart or changed during the run.");
      }
      if (!account.clientIds.includes(clientId)) {
        stop("scope_denied", operation, "SmartCare chart scope is unverified.");
      }
      return { deployment, account };
    }

    function requireOperation(clientId: string, operation: SmartCareOperation) {
      const { deployment, account } = assertScope(clientId, operation);
      if (!isApprovedOperation(account, operation)) {
        stop("scope_denied", operation, "The SmartCare operation is unapproved for this scope.");
      }
      return { deployment, account };
    }

    function isDocumentsOperation(operation: SmartCareOperation): operation is SmartCareDocumentsOperation {
      return documentsOperations.some(candidate => candidate === operation);
    }

    function isApprovedOperation(account: SmartCareDeploymentApproval["accounts"][string], operation: SmartCareOperation) {
      if (!supportedOperations.includes(operation) || !Object.hasOwn(operations, operation) ||
          !Object.hasOwn(account.operationEvidence, operation)) return false;
      if (isDocumentsOperation(operation)) {
        const evidence = account.operationEvidence[operation];
        return typeof evidence?.serverScope === "string" && Boolean(evidence.serverScope.trim()) &&
          (evidence.clinicIdentity === "server_scope" || evidence.clinicIdentity === "metadata");
      }
      return Boolean(account.operationEvidence[operation]);
    }

    function rejectResponseScope(operation: SmartCareDocumentsOperation): never {
      return stop("scope_denied", operation, "SmartCare did not confirm the authorized response scope.");
    }

    async function dispatch(
      clientId: string, operation: SmartCareOperation, fields: Record<string, string>,
      recordReceipt?: (text: string) => void,
    ) {
      const { deployment } = requireOperation(clientId, operation);
      const contract = operations[operation];
      if (Object.keys(fields).length !== contract.fields.length ||
          contract.fields.some(name => !Object.hasOwn(fields, name) || typeof fields[name] !== "string")) {
        stop("scope_denied", operation, "The SmartCare request does not match the approved operation.");
      }
      const path = deployment.applicationBase + contract.path;
      const url = new URL(path, deployment.origin);
      if (url.origin !== page.origin || url.pathname !== path) {
        stop("scope_denied", operation, "The SmartCare request does not match the approved operation.");
      }
      if (contract.query) url.search = new URLSearchParams(contract.query).toString();
      const body = new URLSearchParams(fields);
      if (contract.action !== undefined) body.set("action", contract.action);
      const action = contract.query?.FunctionName || contract.action;
      const name = contract.path.split("/").at(-1)!;
      const started = trace ? performance.now() : 0;
      let text: string;
      try {
        const response = await fetch(url, {
          method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "manual",
          referrerPolicy: "no-referrer", headers: { "X-Requested-With": "XMLHttpRequest" },
          body, signal: AbortSignal.timeout(15000),
        });
        if (response.type === "opaqueredirect" || response.redirected ||
            (response.status >= 300 && response.status < 400) || response.url !== url.href) {
          stop("session_unavailable", operation, "SmartCare returned an unexpected response destination.");
        }
        if (response.status === 401 || response.status === 403) {
          stop("session_unavailable", operation, "SmartCare rejected the browser session.");
        }
        if (response.status !== 200) throw new SmartCareResponseError("Unexpected SmartCare status.");
        if (!recordReceipt) requireOperation(clientId, operation);
        text = await response.text();
        if (/there may be another session that is active/i.test(text) ||
            (/Enter Username/i.test(text) && /Enter Password/i.test(text)) ||
            /<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(text)) {
          stop("session_unavailable", operation, "SmartCare returned a sign-in or active-session warning.");
        }
        if (smartCareSessionExpired(text)) {
          stop("session_unavailable", operation, "SmartCare reported that the session expired.");
        }
      } catch (error) {
        if (error instanceof SmartCareContextError) throw error;
        requireOperation(clientId, operation);
        throw new SmartCareResponseError("The SmartCare response could not be read.");
      } finally {
        trace?.recordRequest(action ? `${name} · ${action}` : name, performance.now() - started);
      }

      // The caller may retain a validated write receipt from the original request after a tab change.
      try {
        if (contract.effect === "write") recordReceipt?.(text);
      } finally {
        requireOperation(clientId, operation);
      }
      return text;
    }

    async function readDocumentsScreen(
      clientId: string, operation: SmartCareDocumentsOperation, parameters: Record<string, string>,
    ) {
      const { deployment, account } = requireOperation(clientId, operation);
      const html = await dispatch(clientId, operation, {
        ajaxRequest: "true", TabIndex: "0", historyId: context.historyId, containerChanged: "true",
        hiddenFieldApplicationHistoryXML: context.historyXml!, CurrentBannerTabIndex: context.bannerTab, ...parameters,
      });
      requireOperation(clientId, operation);
      const content = parseSmartCareHtml(html);
      const metadata = smartCarePageResponse(content, true);
      const hiddenClients = content.querySelectorAll<HTMLInputElement>('input[id$="_Hidden_ClientId"]');
      const clinicRequired = account.operationEvidence[operation]!.clinicIdentity === "metadata";
      const scope = { ClientId: clientId, ClinicId: deployment.clinic };
      const contract = operations[operation];
      if ((clinicRequired && !smartCareIdentityMatches(metadata?.ClinicId, deployment.clinic)) ||
          (operation === "documents_page" && !smartCareIdentityMatches(metadata?.ClientId, clientId)) ||
          !smartCareResponseFieldsAgree(metadata, {
            ...scope, ScreenId: contract.query!.scId, HistoryId: context.historyId, Action: contract.action!,
          }) || !smartCareResponseFieldsAgree(metadata?.ObjectDocumentInformation, scope) ||
          hiddenClients.length > 1 || (hiddenClients.length === 1 && hiddenClients[0].value !== clientId)) {
        rejectResponseScope(operation);
      }
      if (metadata?.ErrorInfo || metadata?.ErrorHTML || metadata?.RequestProcessed === false) {
        throw new SmartCareResponseError("SmartCare rejected the Documents read.");
      }
      return { content, metadata, clinic: deployment.clinic };
    }

    async function listChartDocuments(clientId: string, allDates: boolean) {
      requireOperation(clientId, "documents_list");
      if (allDates) requireOperation(clientId, "documents_page");
      const chart = `clientId=${clientId}^clientName=${context.clientName}`;
      const initial = await readDocumentsScreen(clientId, "documents_list", {
        UCName: "", VerboseData: "", requestParametersValues: `DocumentNavigationName=Documents^${chart}`,
      });
      const initialGrid = smartCareDocumentsGrid(initial.content);
      const documents = new Map<string, SmartCareDocument>();
      const seenIds = new Set<string>();
      if (!allDates) {
        collectSmartCareDocuments(initialGrid, documents, seenIds);
        return documents;
      }

      let pageCount = 1;
      for (let index = 0; index < pageCount; index++) {
        const filters = [
          "ClinicianName=0", "HiddenFieldAutoSearchStaffId=", "StaffName=", "category=", "DocumentNavigationId=",
          "BannerName=", "Status=1", "DueDays=10", "DocumentsCategory=", "CustomFilter=18", "DateFilter=112",
          "IncludeErroredDocument=N", "FromDate=", "ToDate=", "IncludeExternalDocument=N", "sortExpression=EffectiveDate desc",
          `currentPage=${index}`, "ListpageState=E",
        ];
        const { content } = await readDocumentsScreen(clientId, "documents_page", {
          TabIndex: "", UCName: "/ActivityPages/Client/ListPages/DocumentList.ascx",
          VerboseData: "undefined", containerChanged: "undefined", requestParametersValues: `filterValues=${filters.join("#")}`,
        });
        const count = smartCarePageNumber(content, "pageCount");
        const position = smartCarePageNumber(content, "pageIndex");
        if (count === undefined || count > maxDocumentsPages || position !== index || (index > 0 && count !== pageCount)) {
          throw new SmartCareResponseError("SmartCare did not confirm the Documents pagination.");
        }
        pageCount = count;
        const previous = seenIds.size;
        collectSmartCareDocuments(smartCareDocumentsGrid(content), documents, seenIds);
        if ((pageCount === 0 && seenIds.size !== 0) || (pageCount > 1 && seenIds.size === previous)) {
          throw new SmartCareResponseError("SmartCare Documents pagination does not match the grid contents.");
        }
      }
      return documents;
    }

    async function readSavedEditor(clientId: string, documentId: string) {
      const chart = `clientId=${clientId}^clientName=${context.clientName}`;
      const { content, metadata, clinic } = await readDocumentsScreen(clientId, "document_editor", {
        DFATabIndex: "undefined", requestParametersValues: `DocumentId=${documentId}^MoreDetail=N^${chart}`,
      });
      const info = metadata?.ObjectDocumentInformation;
      const documentIds = [...content.querySelectorAll("script")].flatMap(script => [...(script.textContent ?? "")
        .matchAll(/\\u003cDocumentId\\u003e([^\\]*)\\u003c\/DocumentId\\u003e/g)]);
      if (!smartCareResponseFieldsAgree(metadata, { DocumentId: documentId }) ||
          !smartCareResponseFieldsAgree(info, { DocumentId: documentId }) ||
          documentIds.some(match => match[1] !== documentId)) {
        rejectResponseScope("document_editor");
      }
      if (!content.querySelector('input[id$="_Hidden_ClientId"]') || !documentIds.length ||
          !smartCareIdentityMatches(info?.DocumentId, documentId)) {
        throw new SmartCareResponseError("The editor response did not identify the requested client and document.");
      }
      if ((metadata.ScreenWithUnsavedChanges != null && metadata.ScreenWithUnsavedChanges !== "N") ||
          (metadata.UnsavedChangeId !== undefined && !smartCareIdentityMatches(metadata.UnsavedChangeId, "0"))) {
        throw new SmartCareResponseError("The editor loaded pending work instead of the saved draft.");
      }
      if (info.CurrentVersionStatusName !== "In Progress") {
        throw new SmartCareResponseError("The editor response did not confirm the document is In Progress.");
      }
      const dataset = smartCareEditorDataset(metadata.PageDataSetXml);
      const identity = new Map([["ClinicId", clinic], ["ClientId", clientId], ["DocumentId", documentId]]);
      if (dataset && [...dataset.querySelectorAll(":root > Documents > *, :root > DocumentVersions > *")].some(field =>
        identity.has(field.localName) && field.textContent !== identity.get(field.localName))) {
        rejectResponseScope("document_editor");
      }
      const rows = smartCareEditorRows(content);
      const grid = rows[0]?.closest("table") ?? content.querySelector('table[id*="_DiagnosisDocumentTabPage_"][id$="_GridViewInsert"]');
      if (!grid || rows.some(row => row.closest("table") !== grid) || new Set(rows.map(row => row.id)).size !== rows.length) {
        throw new SmartCareResponseError("SmartCare did not return a consistent diagnosis grid.");
      }
      return { diagnoses: readSmartCareEditorRows(rows), revision: smartCareDraftRevision(dataset, documentId),
        dataset, author: info.Author };
    }

    async function readChartDocuments(
      clientId: string, allDates: boolean, documentId?: string,
    ): Promise<Extract<SmartCareReadbackResult, { status: "listed" | "not_in_list_response" | "not_in_progress" | "read" }>> {
      const listing = allDates ? "documents_page" : "documents_list";
      const documents = await listChartDocuments(clientId, allDates);
      requireOperation(clientId, listing);
      if (!documentId) return { status: "listed", clientId, documents: [...documents.values()] };
      const entry = documents.get(documentId);
      if (!entry) return { status: "not_in_list_response", clientId, documentId, documents: [...documents.values()] };
      if (entry.status !== "In Progress") return { status: "not_in_progress", clientId, document: entry };

      const { diagnoses, revision } = await readSavedEditor(clientId, entry.documentId);
      const confirmedDocuments = await listChartDocuments(clientId, allDates);
      requireOperation(clientId, listing);
      const confirmed = confirmedDocuments.get(entry.documentId);
      if (!confirmed || confirmed.status !== entry.status || confirmed.version !== entry.version) {
        throw new SmartCareResponseError("The Diagnosis Document status or version changed between the Documents list and editor reads.");
      }
      return { status: "read", clientId, document: confirmed, diagnoses, documents: [...confirmedDocuments.values()],
        ...(revision ? { revision } : {}) };
    }

    return Object.freeze({
      context,
      readChartDocuments,
      async openSavedDraftForCorrection(clientId: string, documentId: string, version: string) {
        requireOperation(clientId, "grid_delete");
        const draft = (await listChartDocuments(clientId, true)).get(documentId);
        if (draft?.status !== "In Progress" || draft.version !== version) {
          throw new SmartCareResponseError("The saved draft could not be confirmed for correction.");
        }
        return readSavedEditor(clientId, draft.documentId);
      },
      requireOperation(clientId: string, operation: SmartCareOperation) {
        requireOperation(clientId, operation);
      },
      lookupCatalog(clientId: string, icd10: string) {
        if (typeof icd10 !== "string" || !icd10Pattern.test(icd10)) {
          stop("scope_denied", "catalog_lookup", "The SmartCare request does not match the approved operation.");
        }
        const requestParametersValues = [
          "CustomAction=TypeSearchICDKeyword",
          "DXSearchPreference1=0", "DXSearchPreference2=0", "DXSearchPreference3=0",
          "SearchType=ICDCode", `SearchKeyWord=${icd10}`,
        ].join("^");
        return dispatch(clientId, "catalog_lookup", { requestParametersValues });
      },
      post(clientId: string, operation: SmartCareOperation, fields: Record<string, string>, recordReceipt?: (text: string) => void) {
        if (operation === "catalog_lookup" || isDocumentsOperation(operation)) {
          stop("scope_denied", operation, "The SmartCare request does not match the approved operation.");
        }
        return dispatch(clientId, operation, fields, recordReceipt);
      },
      permits(clientId: string, operation: SmartCareOperation) {
        const { account } = assertScope(clientId, operation);
        return isApprovedOperation(account, operation);
      },
      requireFiling(clientId: string) {
        for (const operation of Object.keys(operations) as SmartCareOperation[]) requireOperation(clientId, operation);
      },
      moveTo(next: SmartCarePhase) {
        phase = next;
        trace?.moveTo(next);
      },
    });
  };
})();

function parseSmartCareHtml(html: string): DocumentFragment {
  const template = document.createElement("template");
  // Template contents have no browsing context. Callers only extract data and never insert these nodes.
  // https://html.spec.whatwg.org/multipage/scripting.html#the-template-element
  template.innerHTML = html; // nosemgrep: browser-html-injection
  return template.content;
}

function smartCarePageResponse(page: Document | DocumentFragment, optional = false) {
  const fields = page.querySelectorAll<HTMLInputElement>('input[id$="_HiddenFieldPageResponse"]');
  if (!fields.length && optional) return;
  const data = fields[0]?.value.match(/^##STARTPAGERESPONSEVALUE##([\s\S]+)##ENDPAGERESPONSEVALUE##$/);
  if (fields.length !== 1 || !data) throw new SmartCareResponseError("SmartCare did not return unique page metadata.");
  return parseSmartCareObject(data[1]);
}

function smartCareIdentityMatches(value: unknown, expected: string) {
  return value === expected || (typeof value === "number" && Number.isSafeInteger(value) && String(value) === expected);
}

function smartCareResponseFieldsAgree(fields: Record<string, unknown> | undefined, expected: Record<string, string>) {
  return !fields || Object.entries(expected).every(([name, value]) =>
    !Object.hasOwn(fields, name) || smartCareIdentityMatches(fields[name], value));
}

function smartCarePageNumber(content: DocumentFragment, property: "pageCount" | "pageIndex") {
  const assignment = new RegExp(`\\bdxo\\s*\\.\\s*${property}\\s*=(?!=)[ \\t]*([^;\\r\\n]*)(?:;|$)`, "gm");
  const values = [...content.querySelectorAll("script")].flatMap(script => [...(script.textContent ?? "").matchAll(assignment)]);
  const value = values[0]?.[1]?.trim();
  if (values.length === 1 && /^(?:0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
}

function smartCareDocumentsGrid(content: DocumentFragment) {
  const grids = content.querySelectorAll('[id="GridViewDocumentListRadGrid"]');
  if (grids.length !== 1) throw new SmartCareResponseError("SmartCare did not return a unique Documents grid.");
  return grids[0];
}

function collectSmartCareDocuments(grid: Element, documents: Map<string, SmartCareDocument>, seenIds: Set<string>) {
  for (const link of grid.querySelectorAll<HTMLElement>(".GridLinks, [onclick]")) {
    const handler = link.getAttribute("onclick") ?? "";
    const record = handler.match(/^\s*(?:return\s+)?OpenDocument\s*\(\s*\d+\s*,\s*(\d+)\s*,\s*([1-9]\d*)\s*,/);
    const isDiagnosis = record?.[1] === "978" || link.title.trim() === "Diagnosis Document" ||
      link.textContent?.trim() === "Diagnosis Document";
    const row = link.closest("tr");
    if (isDiagnosis && (!record || record[1] !== "978" || !row)) {
      throw new SmartCareResponseError("SmartCare returned an unrecognized Diagnosis Document link.");
    }
    if (!record || !row) continue;
    const documentId = record[2];
    if (seenIds.has(documentId)) throw new SmartCareResponseError("The Documents list changed during pagination.");
    seenIds.add(documentId);
    if (!isDiagnosis) continue;
    const status = cellText(row, 3);
    const version = cellText(row, 4);
    if (!status || !/^[1-9]\d*$/.test(version)) {
      throw new SmartCareResponseError("SmartCare did not return the Diagnosis Document status or version.");
    }
    documents.set(documentId, { documentId, status, version });
  }
}

function parseSmartCareObject(text: string) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // A JSON parser error can quote response content.
  }
  throw new SmartCareResponseError("SmartCare returned unrecognized response data.");
}

function cellText(row: HTMLTableRowElement, index: number): string {
  const text = row.cells[index]?.textContent;
  if (text == null) throw new SmartCareResponseError("SmartCare returned a grid row with missing columns.");
  return text.trim();
}

async function readSmartCareDiagnosisEditor(
  run: SmartCareRun, clientId: string, documentId: string, pendingId: string,
) {
  run.requireOperation(clientId, "pending_editor");
  const { historyId, bannerTab, clientName } = run.context;
  const chart = `clientId=${clientId}^clientName=${clientName}`;
  const pending = `UnsavedChangeId=${pendingId}^DocumentNavigationName=Diagnosis Document^`;
  const html = await run.post(clientId, "pending_editor", {
    ajaxRequest: "true", TabIndex: "0", historyId, containerChanged: "true", CurrentBannerTabIndex: bannerTab,
    hiddenFieldApplicationHistoryXML: document.querySelector<HTMLInputElement>("#ctl00_hiddenFieldHistoryXML")!.value,
    DFATabIndex: "undefined", requestParametersValues: `${pending}DocumentId=${documentId}^MoreDetail=N^${chart}`,
  });
  const page = parseSmartCareHtml(html);
  const client = page.querySelector<HTMLInputElement>('input[id$="_Hidden_ClientId"]')?.value;
  const metadata = smartCarePageResponse(page);
  if (metadata.ErrorInfo || metadata.ErrorHTML) throw new SmartCareResponseError("SmartCare could not load the diagnosis editor.");
  if (client !== clientId || String(metadata.ObjectDocumentInformation?.DocumentId) !== documentId) {
    throw new SmartCareResponseError("The editor response did not identify the requested client and document.");
  }
  if (String(metadata.ClientId) !== clientId || String(metadata.UnsavedChangeId) !== pendingId ||
      metadata.ScreenWithUnsavedChanges !== "Y") {
    throw new SmartCareResponseError("SmartCare did not load the requested pending edit.");
  }
  return { metadata, diagnoses: readSmartCareEditorRows(smartCareEditorRows(page)) };
}

function smartCareEditorRows(page: Document | DocumentFragment) {
  return [...page.querySelectorAll<HTMLTableRowElement>(
    'tr[id*="_DiagnosisDocumentTabPage_"][id*="_GridViewInsert_DXDataRow"]',
  )];
}

function readSmartCareEditorRows(rows: HTMLTableRowElement[]) {
  return rows.map(row => ({ icd10: cellText(row, 4), type: cellText(row, 9), severity: cellText(row, 10) }));
}

function smartCareEditorDataset(data: unknown) {
  if (data === undefined || data === "") return;
  if (typeof data !== "string") throw new SmartCareResponseError("SmartCare returned an unrecognized editor dataset.");
  const xml = new DOMParser().parseFromString(data, "application/xml");
  if (xml.documentElement.localName !== "DataSetDocumentMaster") {
    throw new SmartCareResponseError("SmartCare returned an unrecognized editor dataset.");
  }
  return xml.documentElement;
}

function smartCareDraftRevision(dataset: Element | undefined, documentId: string) {
  const versions = dataset?.querySelectorAll(":scope > DocumentVersions");
  const documents = dataset?.querySelectorAll(":scope > Documents");
  if (versions?.length !== 1 || documents?.length !== 1) return;
  const [version] = versions;
  const [document] = documents;
  if (document?.querySelector("DocumentId")?.textContent !== documentId ||
      version?.querySelector("DocumentId")?.textContent !== documentId) return;
  const values = [version.querySelector("DocumentVersionId")?.textContent,
    version.querySelector("RevisionNumber")?.textContent, document?.querySelector("ModifiedDate")?.textContent,
    version.querySelector("ModifiedDate")?.textContent];
  if (values.every(value => value)) return JSON.stringify(values);
}

function smartCareSessionExpired(text: string) {
  if (!text.includes("SessionExpired")) return false;
  try {
    return smartCarePageResponse(parseSmartCareHtml(text)).ErrorInfo === "SessionExpired";
  } catch {
    return false;
  }
}

// Compile with npm run build, then paste dist/smartcare-readback.js into the training app console.
globalThis.smartCareReadback = input => {
  if (!globalThis.document || !globalThis.location) {
    return Promise.resolve({ status: "invalid_input", reason: "Run readback in the SmartCare browser tab." });
  }
  return readSmartCare(input, startSmartCareRun("verify"));
};

async function readSmartCare(input: SmartCareReadbackInput | null | undefined, run: SmartCareRun): Promise<SmartCareReadbackResult> {
  const { clientId, documentId, diagnoses, allDates } = input ?? {};
  const id = String(clientId ?? "");
  const targetDocument = documentId == null ? undefined : String(documentId);
  const numericId = /^[1-9]\d*$/;
  if (!numericId.test(id) || (targetDocument !== undefined && !numericId.test(targetDocument))) {
    return { status: "invalid_input", reason: "Provide a client ID and, optionally, a document ID." };
  }
  if (diagnoses !== undefined && (!targetDocument || !Array.isArray(diagnoses) || diagnoses.some(row =>
    typeof row?.icd10 !== "string" || !row.icd10.trim() || typeof row.type !== "string" ||
    (row.severity != null && typeof row.severity !== "string")
  ))) {
    return { status: "invalid_input", reason: "Diagnosis comparison requires a document ID and diagnosis rows." };
  }

  try {
    const result = await run.readChartDocuments(id, Boolean(allDates), targetDocument);
    if (result.status !== "read" || !diagnoses) return result;
    const { document, diagnoses: rows } = result;
    const match = rows.length === diagnoses.length && rows.every((actual, index) => {
      const expected = diagnoses[index];
      return actual.icd10 === expected.icd10.trim().toUpperCase() && actual.type === expected.type &&
        actual.severity === (expected.severity ?? "");
    });
    return { status: match ? "verified" : "mismatch", clientId: id, document, diagnoses: rows };
  } catch (error) {
    if (error instanceof SmartCareContextError) return error.failure;
    const reason = error instanceof SmartCareResponseError ? error.message : "The SmartCare readback could not be confirmed.";
    return { status: "readback_failed", clientId: id, documentId: targetDocument, reason };
  }
}
