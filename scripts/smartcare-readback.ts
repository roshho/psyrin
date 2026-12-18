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
type SmartCareTransportOperation = Exclude<SmartCareOperation, "pending_delete">;
type SmartCareDocumentsOperation = "documents_list" | "documents_page" | "document_editor";
type SmartCareChartReadOperation = SmartCareDocumentsOperation | "pending_list" | "pending_editor";
type SmartCareChartReadEvidence = Readonly<{
  serverScope: string;
  clinicIdentity: "server_scope" | "metadata";
  filingOwnership?: string;
}>;
type SmartCarePendingListEvidence = SmartCareChartReadEvidence & Readonly<{ clientId: string; filingReference?: string }>;
type SmartCarePendingItem = Readonly<{ screen: string; id: string; documentId: string; token?: string }>;
type SmartCareDraftRestorationEvidence = Readonly<{ targetAtUse: string }>;
type SmartCareReceiptEvidence = Readonly<{ receiptBinding: string }>;

var SmartCareContextError = class extends Error {
  constructor(readonly failure: SmartCareRequestFailure) {
    super(failure.reason);
  }
};

var SmartCareResponseError = class extends Error {};
var SmartCarePendingReadError = class extends SmartCareResponseError {};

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
      [Operation in SmartCareOperation]: Operation extends "pending_list" ? SmartCarePendingListEvidence :
        Operation extends SmartCareChartReadOperation ? SmartCareChartReadEvidence :
        Operation extends "draft_delete" ? SmartCareDraftRestorationEvidence :
        Operation extends "autosave" | "unsigned_save" ? SmartCareReceiptEvidence : string;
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
type SmartCareFilingScope = readonly [origin: string, applicationBase: string, clinic: string, clientId: string, operator: string];

var startSmartCareRun = (() => {
  // Enrollment requires independent evidence and integration-owner review. See docs/smartcare-request-inventory.md.
  const approvedDeployments: readonly SmartCareDeploymentApproval[] = [];
  const documentsOperations = ["documents_list", "documents_page", "document_editor"] as const;
  const chartReadOperations = [...documentsOperations, "pending_list", "pending_editor"] as const;
  const supportedOperations: readonly SmartCareOperation[] = ["catalog_lookup", ...chartReadOperations, "draft_delete"];
  const maxDocumentsPages = 100;
  const icd10Pattern = /^[A-Z][0-9][A-Z0-9](?:\.[A-Z0-9]{1,4})?$/;
  const pendingLink = new RegExp(
    String.raw`^\s*OpenUnsavedChangesDocument\(\s*\d+,\s*([1-9]\d*),\s*unescape\('[^']*'\),\s*\d+,\s*unescape\('[^']*'\),` +
    String.raw`\s*(\d+),\s*(\d+),\s*(0|[1-9]\d*),\s*unescape\('[^']*'\),\s*\d+,\s*([1-9]\d*),\s*(0|[1-9]\d*)` +
    String.raw`(?:,\s*'[^']*',\s*unescape\('([^']*)'\))?\s*\)\s*;?\s*$`,
  );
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
  const operations: Readonly<Record<SmartCareTransportOperation, SmartCareOperationContract>> = {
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
    draft_delete: {
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "deletedocument", fields: documentFields, effect: "write",
    },
  };

  return function startSmartCareRun(phase: SmartCarePhase, trace?: SmartCareTrace) {
    const context = Object.freeze(smartCareContext());
    const runRef = globalThis.crypto?.randomUUID?.();
    let verifiedAllDates = false;
    let lastPending: readonly SmartCarePendingItem[] = [];
    let verifiedPendingEmpty = false;
    let verifiedRestoreTarget: SmartCareDocument | undefined;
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
          !current.historyXml || ((isChartReadOperation(operation) || operation === "draft_delete") &&
            current.historyXml !== context.historyXml)) {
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
      if (!isApprovedOperation(account, clientId, operation)) {
        stop("scope_denied", operation, "The SmartCare operation is unapproved for this scope.");
      }
      return { deployment, account };
    }

    function isChartReadOperation(operation: SmartCareOperation): operation is SmartCareChartReadOperation {
      return chartReadOperations.some(candidate => candidate === operation);
    }

    function isApprovedOperation(account: SmartCareDeploymentApproval["accounts"][string], clientId: string, operation: SmartCareOperation) {
      if (operation === "pending_delete") return false;
      if (!supportedOperations.includes(operation) || !Object.hasOwn(operations, operation) ||
          !Object.hasOwn(account.operationEvidence, operation)) return false;
      if (isChartReadOperation(operation)) {
        const evidence = account.operationEvidence[operation];
        return typeof evidence?.serverScope === "string" && Boolean(evidence.serverScope.trim()) &&
          (evidence.clinicIdentity === "server_scope" || evidence.clinicIdentity === "metadata") &&
          (operation !== "pending_list" || account.operationEvidence.pending_list?.clientId === clientId);
      }
      if (operation === "draft_delete") {
        const evidence = account.operationEvidence.draft_delete;
        return typeof evidence?.targetAtUse === "string" && Boolean(evidence.targetAtUse.trim());
      }
      if (operation === "autosave" || operation === "unsigned_save") {
        const evidence = account.operationEvidence[operation];
        return typeof evidence?.receiptBinding === "string" && Boolean(evidence.receiptBinding.trim());
      }
      return Boolean(account.operationEvidence[operation]);
    }

    function rejectResponseScope(operation: SmartCareOperation): never {
      return stop("scope_denied", operation, "SmartCare did not confirm the authorized response scope.");
    }

    function requireReceiptIdentity(
      clientId: string, operation: "autosave" | "unsigned_save" | "draft_delete",
      receipt: Record<string, unknown>, identity: Record<string, string>,
    ) {
      const expected = {
        ClientId: clientId, ClinicId: deployment!.clinic, OperatorId: context.operator, HistoryId: context.historyId,
        ScreenId: "978", Action: operations[operation].query?.FunctionName ?? operations[operation].action!, ...identity,
      };
      if (!Object.entries(expected).every(([name, value]) => smartCareIdentityMatches(receipt[name], value)) ||
          !smartCareResponseFieldsAgree(receipt.ObjectDocumentInformation as Record<string, unknown> | undefined, expected)) {
        rejectResponseScope(operation);
      }
    }

    function readSavedReceiptRevision(clientId: string, documentId: string, datasetXml: unknown) {
      const dataset = smartCareEditorDataset(datasetXml);
      const identity = new Map([["ClinicId", deployment!.clinic], ["ClientId", clientId], ["DocumentId", documentId]]);
      if (dataset && [...dataset.querySelectorAll(":root > Documents > *, :root > DocumentVersions > *")].some(field =>
        identity.has(field.localName) && field.textContent !== identity.get(field.localName))) {
        rejectResponseScope("unsigned_save");
      }
      return smartCareDraftRevision(dataset, documentId);
    }

    async function dispatch(
      clientId: string, operation: SmartCareTransportOperation, fields: Record<string, string>,
      recordReceipt?: (text: string) => void | Promise<void>,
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
        if (contract.effect === "write") await recordReceipt?.(text);
      } finally {
        requireOperation(clientId, operation);
      }
      return text;
    }

    async function readChartScreen(
      clientId: string, operation: SmartCareDocumentsOperation | "pending_editor", parameters: Record<string, string>,
    ) {
      const { deployment, account } = requireOperation(clientId, operation);
      const html = await dispatch(clientId, operation, {
        ajaxRequest: "true", TabIndex: "0", historyId: context.historyId, containerChanged: "true",
        hiddenFieldApplicationHistoryXML: context.historyXml!, CurrentBannerTabIndex: context.bannerTab, ...parameters,
      });
      requireOperation(clientId, operation);
      const template = document.createElement("template");
      template.innerHTML = html;
      const content = template.content;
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
      if (allDates) {
        verifiedAllDates = false;
        requireOperation(clientId, "documents_page");
      }
      const chart = `clientId=${clientId}^clientName=${context.clientName}`;
      const initial = await readChartScreen(clientId, "documents_list", {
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
        const { content } = await readChartScreen(clientId, "documents_page", {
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
      verifiedAllDates = true;
      return documents;
    }

    async function readChartPending(clientId: string) {
      const operation = "pending_list";
      lastPending = [];
      verifiedPendingEmpty = false;
      const { deployment, account } = requireOperation(clientId, operation);
      if (!verifiedAllDates) {
        stop("scope_denied", operation, "The authorized chart's Documents list must be verified first.");
      }
      const text = await dispatch(clientId, operation, {});
      requireOperation(clientId, operation);
      let result: Record<string, unknown>;
      try {
        result = parseSmartCareObject(text);
      } catch {
        throw new SmartCarePendingReadError("The SmartCare pending list could not be confirmed.");
      }
      if ((account.operationEvidence.pending_list!.clinicIdentity === "metadata" &&
          !smartCareIdentityMatches(result.ClinicId, deployment.clinic)) ||
          !smartCareResponseFieldsAgree(result, { ClientId: clientId, ClinicId: deployment.clinic,
            HistoryId: context.historyId, FunctionName: "GetUnsavedChangesList" })) {
        rejectResponseScope(operation);
      }
      if (result.Error || typeof result.UnsavedChangeHTML !== "string") {
        throw new SmartCarePendingReadError("The SmartCare pending list could not be confirmed.");
      }
      if (result.UnsavedChangeHTML === "") {
        if (!smartCareIdentityMatches(result.UnsavedChangeId, "0")) rejectResponseScope(operation);
        verifiedPendingEmpty = true;
        return [];
      }
      const template = document.createElement("template");
      template.innerHTML = result.UnsavedChangeHTML;
      const entries = [...template.content.querySelectorAll("a, [onclick]")];
      if (!entries.length) throw new SmartCarePendingReadError("SmartCare returned unrecognized pending work that needs review.");
      const seen = new Set<string>();
      const pending = entries.map(element => {
        const handler = element.getAttribute("onclick") ?? "";
        const match = handler.match(pendingLink);
        if (!match) throw new SmartCarePendingReadError("SmartCare returned an unrecognized pending item that needs review.");
        const [, screen, client, selectedClient, linkedDocument, id, documentId, encodedFilters] = match;
        if (client !== clientId || selectedClient !== clientId || seen.has(id) ||
            (linkedDocument !== "0" && documentId !== "0" && linkedDocument !== documentId)) {
          rejectResponseScope(operation);
        }
        seen.add(id);
        const tokens = encodedFilters && [...encodedFilters.matchAll(/(?:^|%5E)(?:%23text%3D)?PsyrinFilingAttempt%3D([a-f0-9-]+)(?=%5E|$)/gi)];
        return Object.freeze({ screen, id, documentId: documentId === "0" ? linkedDocument : documentId,
          token: tokens && tokens.length === 1 ? tokens[0][1] : undefined });
      });
      if (!smartCareIdentityMatches(result.UnsavedChangeId, "0") &&
          !(pending.length === 1 && smartCareIdentityMatches(result.UnsavedChangeId, pending[0].id))) {
        rejectResponseScope(operation);
      }
      lastPending = Object.freeze(pending);
      return lastPending;
    }

    function requireSavedOwnershipEvidence(clientId: string) {
      const evidence = requireOperation(clientId, "document_editor").account.operationEvidence.document_editor?.filingOwnership;
      if (typeof evidence !== "string" || !evidence.trim()) {
        stop("scope_denied", "document_editor", "SmartCare filing ownership evidence is unapproved for this scope.");
      }
    }

    async function readSavedEditor(clientId: string, documentId: string, filingAttempt?: string) {
      if (filingAttempt) requireSavedOwnershipEvidence(clientId);
      const chart = `clientId=${clientId}^clientName=${context.clientName}`;
      const { content, metadata, clinic } = await readChartScreen(clientId, "document_editor", {
        DFATabIndex: "undefined", requestParametersValues: `DocumentId=${documentId}^MoreDetail=N^${chart}`,
      });
      const info = metadata?.ObjectDocumentInformation;
      if (filingAttempt && (metadata?.FilingAttempt !== filingAttempt ||
          !smartCareIdentityMatches(metadata.FilingOperatorId, context.operator))) {
        stop("scope_denied", "document_editor", "SmartCare did not confirm ownership of the saved filing.");
      }
      const documentIds = smartCareSerializedDocumentIds(content);
      if (!smartCareResponseFieldsAgree(metadata, { DocumentId: documentId }) ||
          !smartCareResponseFieldsAgree(info, { DocumentId: documentId }) ||
          documentIds.some(id => id !== documentId)) {
        rejectResponseScope("document_editor");
      }
      if (!content.querySelector('input[id$="_Hidden_ClientId"]') || !documentIds.length ||
          !smartCareIdentityMatches(info?.DocumentId, documentId)) {
        throw new SmartCareResponseError("The editor response did not identify the requested client and document.");
      }
      if ((metadata.ScreenWithUnsavedChanges !== undefined && metadata.ScreenWithUnsavedChanges !== "N") ||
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
      return { diagnoses: readSmartCareDiagnosisGrid(content), revision: smartCareDraftRevision(dataset, documentId) };
    }

    async function readPendingEditor(clientId: string, item: SmartCarePendingItem) {
      const operation = "pending_editor";
      requireOperation(clientId, operation);
      if (!lastPending.includes(item) || item.screen !== "978" || item.documentId !== "0") {
        stop("scope_denied", operation, "The pending edit is not verified for this filing.");
      }
      const { id, documentId } = item;
      const { content, metadata, clinic } = await readChartScreen(clientId, operation, {
        DFATabIndex: "undefined", requestParametersValues: [
          `UnsavedChangeId=${id}`, "DocumentNavigationName=Diagnosis Document", `DocumentId=${documentId}`,
          "MoreDetail=N", `clientId=${clientId}`, `clientName=${context.clientName}`,
        ].join("^"),
      });
      const info = metadata?.ObjectDocumentInformation;
      const identity = { DocumentId: documentId, UnsavedChangeId: id };
      if (!content.querySelector('input[id$="_Hidden_ClientId"]') ||
          !smartCareIdentityMatches(metadata?.ClientId, clientId) || !smartCareIdentityMatches(metadata?.UnsavedChangeId, id) ||
          metadata?.ScreenWithUnsavedChanges !== "Y" || !smartCareIdentityMatches(info?.DocumentId, documentId) ||
          !smartCareResponseFieldsAgree(metadata, identity) || !smartCareResponseFieldsAgree(info, identity) ||
          smartCareSerializedDocumentIds(content).some(value => value !== documentId)) {
        rejectResponseScope(operation);
      }
      const dataset = smartCareEditorDataset(metadata.PageDataSetXml);
      const expected = new Map(Object.entries({ ...identity, ClientId: clientId, ClinicId: clinic }));
      if (dataset && [...dataset.querySelectorAll("ClientId, ClinicId, DocumentId, UnsavedChangeId")].some(field =>
        field.textContent !== expected.get(field.localName))) {
        rejectResponseScope(operation);
      }
      return readSmartCareDiagnosisGrid(content);
    }

    async function readChartDocuments(
      clientId: string, allDates: boolean, documentId?: string, filingAttempt?: string,
    ): Promise<Extract<SmartCareReadbackResult, { status: "listed" | "not_in_list_response" | "not_in_progress" | "read" }>> {
      verifiedRestoreTarget = undefined;
      const listing = allDates ? "documents_page" : "documents_list";
      const documents = await listChartDocuments(clientId, allDates);
      requireOperation(clientId, listing);
      if (!documentId) return { status: "listed", clientId, documents: [...documents.values()] };
      const entry = documents.get(documentId);
      if (!entry) return { status: "not_in_list_response", clientId, documentId, documents: [...documents.values()] };
      if (entry.status !== "In Progress") return { status: "not_in_progress", clientId, document: entry };

      const { diagnoses, revision } = await readSavedEditor(clientId, entry.documentId, filingAttempt);
      const confirmedDocuments = await listChartDocuments(clientId, allDates);
      requireOperation(clientId, listing);
      const confirmed = confirmedDocuments.get(entry.documentId);
      if (!confirmed || confirmed.status !== entry.status || confirmed.version !== entry.version) {
        throw new SmartCareResponseError("The Diagnosis Document status or version changed between the Documents list and editor reads.");
      }
      if (allDates && filingAttempt && revision) verifiedRestoreTarget = Object.freeze(confirmed);
      return { status: "read", clientId, document: confirmed, diagnoses, documents: [...confirmedDocuments.values()],
        ...(revision ? { revision } : {}) };
    }

    return Object.freeze({
      context,
      requireReceiptIdentity,
      readSavedReceiptRevision,
      filingScope(clientId: string): SmartCareFilingScope {
        const { deployment } = assertScope(clientId, "documents_list");
        return [deployment.origin, deployment.applicationBase, deployment.clinic, clientId, context.operator];
      },
      readChartDocuments,
      readChartPending,
      readPendingEditor,
      hasPendingReferenceEvidence(clientId: string) {
        const evidence = requireOperation(clientId, "pending_list").account.operationEvidence.pending_list?.filingReference;
        return typeof evidence === "string" && Boolean(evidence.trim());
      },
      async deleteFilingDraft(clientId: string, document: SmartCareDocument) {
        const operation = "draft_delete";
        if (document !== verifiedRestoreTarget || !verifiedPendingEmpty) {
          stop("scope_denied", operation, "The restoration target is not verified for this filing.");
        }
        verifiedRestoreTarget = undefined;
        verifiedPendingEmpty = false;
        const html = await dispatch(clientId, operation, {
          ajaxRequest: "true", historyId: context.historyId,
          requestParametersValues: `documentId=${document.documentId}^UnsavedChangeId=0^DocumentNavigationId=0^DocumentNavigationName=Diagnosis Document`,
        });
        const template = globalThis.document.createElement("template");
        template.innerHTML = html;
        const receipt = smartCarePageResponse(template.content);
        requireReceiptIdentity(clientId, operation, receipt, { DocumentId: document.documentId, DocumentVersion: document.version });
        if (receipt.RequestProcessed !== true || receipt.ErrorInfo !== "" || receipt.ErrorHTML !== "") {
          throw new SmartCareResponseError("SmartCare did not confirm the restoration request.");
        }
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
      post(clientId: string, operation: SmartCareOperation, fields: Record<string, string>, recordReceipt?: (text: string) => void | Promise<void>) {
        if (operation === "catalog_lookup" || isChartReadOperation(operation) ||
            operation === "draft_delete" || operation === "pending_delete") {
          stop("scope_denied", operation, "The SmartCare request does not match the approved operation.");
        }
        lastPending = [];
        verifiedPendingEmpty = false;
        verifiedRestoreTarget = undefined;
        return dispatch(clientId, operation, fields, recordReceipt);
      },
      permits(clientId: string, operation: SmartCareOperation) {
        const { account } = assertScope(clientId, operation);
        return isApprovedOperation(account, clientId, operation);
      },
      requireFiling(clientId: string) {
        for (const operation of Object.keys(operations) as SmartCareTransportOperation[]) requireOperation(clientId, operation);
        requireSavedOwnershipEvidence(clientId);
      },
      moveTo(next: SmartCarePhase) {
        phase = next;
        trace?.moveTo(next);
      },
    });
  };
})();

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

function smartCareSerializedDocumentIds(content: DocumentFragment) {
  return [...content.querySelectorAll("script")].flatMap(script => [...(script.textContent ?? "")
    .matchAll(/\\u003cDocumentId\\u003e([^\\]*)\\u003c\/DocumentId\\u003e/g)].map(match => match[1]));
}

function readSmartCareDiagnosisGrid(content: DocumentFragment) {
  const rows = [...content.querySelectorAll<HTMLTableRowElement>(
    'tr[id*="_DiagnosisDocumentTabPage_"][id*="_GridViewInsert_DXDataRow"]',
  )];
  const grid = rows[0]?.closest("table") ?? content.querySelector('table[id*="_DiagnosisDocumentTabPage_"][id$="_GridViewInsert"]');
  if (!grid || rows.some(row => row.closest("table") !== grid) || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new SmartCareResponseError("SmartCare did not return a consistent diagnosis grid.");
  }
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
    const template = document.createElement("template");
    template.innerHTML = text;
    return smartCarePageResponse(template.content).ErrorInfo === "SessionExpired";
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

async function readSmartCare(
  input: SmartCareReadbackInput | null | undefined, run: SmartCareRun, filingAttempt?: string,
): Promise<SmartCareReadbackResult> {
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
    const result = await run.readChartDocuments(id, Boolean(allDates), targetDocument, filingAttempt);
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
