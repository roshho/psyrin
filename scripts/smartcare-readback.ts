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
type SmartCareFilingWrite = "draft_new" | "grid_delete" | "grid_insert" | "autosave" | "unsigned_save";
type SmartCareDocumentsOperation = "documents_list" | "documents_page" | "document_editor";
type SmartCareChartReadOperation = SmartCareDocumentsOperation | "pending_list" | "pending_editor";
type SmartCareChartReadEvidence = Readonly<{
  serverScope: string;
  clinicIdentity: "server_scope" | "metadata";
}>;
type SmartCareSavedEditorEvidence = SmartCareChartReadEvidence & Readonly<{
  revisionDataset: "required" | "optional";
  filingOwnership?: string;
}>;
type SmartCarePendingListEvidence = SmartCareChartReadEvidence & Readonly<{ clientId: string; filingReference?: string }>;
type SmartCarePendingItem = Readonly<{ screen: string; id: string; documentId: string; token?: string }>;
type SmartCareDraftRestorationEvidence = Readonly<{ targetAtUse: string }>;
type SmartCareFilingWriteEvidence = SmartCareDraftRestorationEvidence & Readonly<{ receiptBinding: string }>;
type SmartCareUnsignedSaveEvidence = SmartCareFilingWriteEvidence & Readonly<{
  unsignedValidation: string;
  rejectionCleanup: string;
}>;
type SmartCareSavedReceipt =
  | { documentId: "0" }
  | { documentId: string; documentVersion: string; revision: string; validationPassed: boolean };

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
        Operation extends "document_editor" ? SmartCareSavedEditorEvidence :
        Operation extends SmartCareChartReadOperation ? SmartCareChartReadEvidence :
        Operation extends "draft_delete" ? SmartCareDraftRestorationEvidence :
        Operation extends "unsigned_save" ? SmartCareUnsignedSaveEvidence :
        Operation extends SmartCareFilingWrite ? SmartCareFilingWriteEvidence : string;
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
  const smartCareAssignment = {
    origin: "https://dtappleseedsc.smartcarenet.com",
    applicationBase: "/AppleseedSmartcareTrain",
    clinic: "AppleseedSmartcareTrain",
    operator: "761",
    clientIds: ["14815", "14824", "14838", "14873", "14840"],
  };
  // Enrollment requires independent evidence and integration-owner review. See docs/smartcare-request-inventory.md.
  const approvedDeployments: readonly SmartCareDeploymentApproval[] = [];
  const documentsOperations = ["documents_list", "documents_page", "document_editor"] as const;
  const chartReadOperations = [...documentsOperations, "pending_list", "pending_editor"] as const;
  const filingWrites = ["draft_new", "grid_delete", "grid_insert", "autosave", "unsigned_save"] as const;
  const assignmentOperations: readonly SmartCareTransportOperation[] = [
    "catalog_lookup", ...documentsOperations, "pending_editor", ...filingWrites, "unsigned_validation", "draft_delete",
  ];
  const supportedOperations: readonly SmartCareOperation[] = ["catalog_lookup", ...chartReadOperations, "draft_delete"];
  const maxDocumentsPages = 100;
  const icd10Pattern = /^[A-Z][0-9][A-Z0-9](?:\.[A-Z0-9]{1,4})?$/;
  const positiveId = /^[1-9]\d*$/;
  const filingReference = "PsyrinFilingAttempt";
  const filingToken = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  const documentNamespace = "http://tempuri.org/DataSetDocumentMaster.xsd";
  const schemaInstance = "http://www.w3.org/2001/XMLSchema-instance";
  const namespaces = { _xmlns: documentNamespace, "_xmlns:xsi": schemaInstance };
  const navigation = "DocumentNavigationId=0^DocumentNavigationName=Diagnosis Document";
  const gridTarget = {
    UCName: "/ICD10Diagnosis/Documents/ICDTenDiagnosis.ascx", parentChildUcName: "CustomGrid",
    PrimaryKey: "DocumentDiagnosisCodeId", TabIndex: "0", FormSectionGroupId: "",
  };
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
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "validatedocument", fields: documentFields,
      effect: "read",
    },
    draft_delete: {
      path: "/BasePages/Documents.aspx", query: screenQuery, action: "deletedocument", fields: documentFields, effect: "write",
    },
  };

  function diagnosisXml(row: SmartCareDiagnosisInput, mapping: SmartCareCatalogMapping, order: number) {
    const xml = document.implementation.createDocument(null, "MainDataSet");
    xml.documentElement.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:xsi", schemaInstance);
    const diagnosis = xml.createElement("DocumentDiagnosisCodes");
    const fields = {
      ICD10Code: row.icd10, ICD9Code: null, ICD10CodeId: mapping.ICD10CodeId, SNOMEDCODE: mapping.SNOMEDCTCode,
      SNOMEDCTCodeId: mapping.SNOMEDCTCodeId, SNOMEDCTDescription: mapping.SNOMEDCTDescription, DSMDescription: mapping.DSMDescription,
      RuleOut: "N", RuleOutText: null, DiagnosisType: smartCareDiagnosisTypes.get(row.type), Specifier: null,
      Severity: smartCareDiagnosisSeverities.get(row.severity ?? ""), Source: null, Remission: null, DiagnosisOrder: order, Billable: mapping.Billable,
      Comments: null, PushToClientClinicalProblem: "N", ProgramId: -1, SUD: "N", DocumentDiagnosisCodeId: null,
      DocumentVersionId: "-1", DiagnosisTypeText: row.type, SeverityText: row.severity || null, RemissionText: null, ProgramIdText: " ",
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

  return function startSmartCareRun(phase: SmartCarePhase, trace?: SmartCareTrace) {
    const context = Object.freeze(smartCareContext());
    const runRef = globalThis.crypto?.randomUUID?.();
    let verifiedAllDates = false;
    let lastPending: readonly SmartCarePendingItem[] = [];
    let verifiedPendingEmpty = false;
    let verifiedRestoreTarget: SmartCareDocument | undefined;
    let latestDocuments: ReadonlyMap<string, SmartCareDocument> | undefined;
    let stagedFiling: Readonly<{ attempt: string; pendingId: string; author: string; rows: readonly SmartCareDiagnosisInput[] }> | undefined;
    let verifiedStagedPending: SmartCarePendingItem | undefined;
    let assignmentPendingReviewed = false;
    const page = new URL(location.href);
    const assignment = page.origin === smartCareAssignment.origin &&
      page.pathname === `${smartCareAssignment.applicationBase}/BasePages/Application.aspx`;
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
      if ((!assignment && (!deployment?.clinic || !(Date.parse(deployment.validUntil) > Date.now()))) ||
          location.origin !== page.origin || location.pathname !== page.pathname) {
        stop("scope_denied", operation, "SmartCare deployment scope is unverified.");
      }
      const current = smartCareContext();
      if (assignment && document.querySelector("#ctl00_OrganisationName")?.textContent?.split("|")[0].trim() !== smartCareAssignment.clinic) {
        stop("scope_denied", operation, "SmartCare did not identify the Appleseed training clinic.");
      }
      if (!context.timestamp || current.timestamp !== context.timestamp || !/^[1-9]\d*$/.test(context.operator) ||
          current.operator !== context.operator || !/^[1-9]\d*$/.test(context.historyId) || !/^\d+$/.test(context.bannerTab) ||
          !context.historyXml || current.historyXml !== context.historyXml) {
        stop("session_unavailable", operation, "The SmartCare browser session is unavailable or changed.");
      }
      if (assignment ? context.operator !== smartCareAssignment.operator : !account?.role || !account.sessionEvidence) {
        stop("scope_denied", operation, "SmartCare operator scope is unverified.");
      }
      if (clientId !== context.clientId || clientId !== current.clientId ||
          current.historyId !== context.historyId || current.bannerTab !== context.bannerTab ||
          typeof context.clientName !== "string" || !context.clientName || context.clientName.includes("^") ||
          current.clientName !== context.clientName) {
        stop("wrong_client", operation, "The open SmartCare chart does not match the requested chart or changed during the run.");
      }
      if (!(assignment ? smartCareAssignment.clientIds : account!.clientIds).includes(clientId)) {
        stop("scope_denied", operation, "SmartCare chart scope is unverified.");
      }
      return { deployment: (assignment ? smartCareAssignment : deployment)!, account: account! };
    }

    function requireOperation(clientId: string, operation: SmartCareOperation) {
      const { deployment, account } = assertScope(clientId, operation);
      if (!permitsOperation(account, clientId, operation)) {
        stop("scope_denied", operation, "The SmartCare operation is unapproved for this scope.");
      }
      return { deployment, account };
    }

    function permitsOperation(account: SmartCareDeploymentApproval["accounts"][string], clientId: string, operation: SmartCareOperation) {
      return assignment
        ? operation !== "pending_delete" && assignmentOperations.includes(operation)
        : isApprovedOperation(account, clientId, operation);
    }

    function isChartReadOperation(operation: SmartCareOperation): operation is SmartCareChartReadOperation {
      return chartReadOperations.some(candidate => candidate === operation);
    }

    function isFilingWrite(operation: SmartCareOperation): operation is SmartCareFilingWrite {
      return filingWrites.some(candidate => candidate === operation);
    }

    function isApprovedOperation(account: SmartCareDeploymentApproval["accounts"][string], clientId: string, operation: SmartCareOperation) {
      if (operation === "pending_delete" || operation === "unsigned_validation") return false;
      if (!supportedOperations.includes(operation) || !Object.hasOwn(operations, operation) ||
          !Object.hasOwn(account.operationEvidence, operation)) return false;
      if (isChartReadOperation(operation)) {
        const evidence = account.operationEvidence[operation];
        const revisionDataset = account.operationEvidence.document_editor?.revisionDataset;
        return typeof evidence?.serverScope === "string" && Boolean(evidence.serverScope.trim()) &&
          (evidence.clinicIdentity === "server_scope" || evidence.clinicIdentity === "metadata") &&
          (operation !== "document_editor" || revisionDataset === "required" || revisionDataset === "optional") &&
          (operation !== "pending_list" || account.operationEvidence.pending_list?.clientId === clientId);
      }
      if (operation === "draft_delete") {
        const evidence = account.operationEvidence.draft_delete;
        return typeof evidence?.targetAtUse === "string" && Boolean(evidence.targetAtUse.trim());
      }
      if (isFilingWrite(operation)) {
        const evidence = account.operationEvidence[operation];
        const save = account.operationEvidence.unsigned_save;
        return hasEvidence(evidence?.targetAtUse) && hasEvidence(evidence?.receiptBinding) &&
          (operation !== "unsigned_save" || (hasEvidence(save?.unsignedValidation) && hasEvidence(save?.rejectionCleanup)));
      }
      return Boolean(account.operationEvidence[operation]);
    }

    function hasEvidence(value: unknown) {
      return typeof value === "string" && Boolean(value.trim());
    }

    function rejectResponseScope(operation: SmartCareOperation): never {
      return stop("scope_denied", operation, "SmartCare did not confirm the authorized response scope.");
    }

    function requireReceiptIdentity(
      clientId: string, operation: SmartCareFilingWrite | "draft_delete",
      receipt: Record<string, unknown>, identity: Record<string, string>,
    ) {
      const expected = {
        ClientId: clientId, ClinicId: (assignment ? smartCareAssignment : deployment)!.clinic, OperatorId: context.operator, HistoryId: context.historyId,
        ScreenId: "978", Action: operations[operation].query?.FunctionName ?? operations[operation].action!, ...identity,
      };
      if (!(assignment ? smartCareResponseFieldsAgree(receipt, expected) :
          Object.entries(expected).every(([name, value]) => smartCareIdentityMatches(receipt[name], value))) ||
          !smartCareResponseFieldsAgree(receipt, { FunctionName: expected.Action }) ||
          !smartCareResponseFieldsAgree(receipt.ObjectDocumentInformation as Record<string, unknown> | undefined, expected)) {
        rejectResponseScope(operation);
      }
    }

    function readSavedRevision(
      clientId: string, operation: "document_editor" | "unsigned_save", documentId: string, version: string, datasetXml: unknown,
    ) {
      const dataset = smartCareEditorDataset(datasetXml);
      const clinic = (assignment ? smartCareAssignment : deployment)!.clinic;
      const identity = new Map([["ClinicId", clinic], ["ClientId", clientId], ["DocumentId", documentId]]);
      if (dataset && [...dataset.querySelectorAll("ClinicId, ClientId, DocumentId")].some(field =>
        field.children.length || field.textContent !== identity.get(field.localName))) {
        rejectResponseScope(operation);
      }
      const revision = smartCareDraftRevision(dataset, documentId);
      if (!revision) throw new SmartCareResponseError("SmartCare did not confirm the expected saved revision.");
      if (revision.number !== version) throw new SmartCareResponseError("The saved document version changed from the expected version.");
      return revision.identity;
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
      requireOperation(clientId, operation);
      try {
        const response = await fetch(url, {
          method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "manual",
          referrerPolicy: assignment ? "same-origin" : "no-referrer", headers: { "X-Requested-With": "XMLHttpRequest" },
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
        const sessionWarning = /there may be another session that is active/i.test(text) ||
          (/Enter Username/i.test(text) && /Enter Password/i.test(text)) ||
          /<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(text);
        // SmartCare document pages include a hidden password prompt for signing.
        const processedAssignmentPage = assignment && sessionWarning && contract.action !== undefined &&
          smartCarePageResponse(parseSmartCareHtml(text), true);
        if (sessionWarning && !(processedAssignmentPage?.RequestProcessed === true &&
            smartCareIdentityMatches(processedAssignmentPage.ClientId, clientId) &&
            processedAssignmentPage.Action === contract.action)) {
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
        if (contract.effect === "write" && recordReceipt) await recordReceipt(text);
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
      const content = parseSmartCareHtml(html);
      const metadata = smartCarePageResponse(content, true);
      const hiddenClients = content.querySelectorAll<HTMLInputElement>('input[id$="_Hidden_ClientId"]');
      const clinicRequired = !assignment && account.operationEvidence[operation]!.clinicIdentity === "metadata";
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
        latestDocuments = undefined;
        requireOperation(clientId, "documents_page");
      }
      const chart = `clientId=${clientId}^clientName=${context.clientName}`;
      const initial = await readChartScreen(clientId, "documents_list", {
        UCName: "", VerboseData: "", requestParametersValues: `DocumentNavigationName=Documents^${chart}`,
      });
      const documents = new Map<string, SmartCareDocument>();
      const seenIds = new Set<string>();
      if (!allDates) {
        collectSmartCareDocuments(smartCareDocumentsGrid(initial.content), documents, seenIds, assignment);
        return documents;
      }
      smartCareDocumentsGrid(initial.content);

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
        collectSmartCareDocuments(smartCareDocumentsGrid(content), documents, seenIds, assignment);
        if ((pageCount === 0 && seenIds.size !== 0) || (pageCount > 1 && seenIds.size === previous)) {
          throw new SmartCareResponseError("SmartCare Documents pagination does not match the grid contents.");
        }
      }
      verifiedAllDates = true;
      latestDocuments = documents;
      return documents;
    }

    async function readChartPending(clientId: string) {
      const operation = "pending_list";
      lastPending = [];
      verifiedPendingEmpty = false;
      verifiedStagedPending = undefined;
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
      const entries = [...parseSmartCareHtml(result.UnsavedChangeHTML).querySelectorAll("a, [onclick]")];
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
      if (assignment) return;
      const evidence = requireOperation(clientId, "document_editor").account.operationEvidence.document_editor?.filingOwnership;
      if (typeof evidence !== "string" || !evidence.trim()) {
        stop("scope_denied", "document_editor", "SmartCare filing ownership evidence is unapproved for this scope.");
      }
    }

    async function readSavedEditor(clientId: string, { documentId, version }: SmartCareDocument, filingAttempt?: string) {
      if (filingAttempt) requireSavedOwnershipEvidence(clientId);
      const chart = `clientId=${clientId}^clientName=${context.clientName}`;
      const { content, metadata } = await readChartScreen(clientId, "document_editor", {
        DFATabIndex: "undefined", requestParametersValues: `DocumentId=${documentId}^MoreDetail=N^${chart}`,
      });
      const info = metadata?.ObjectDocumentInformation;
      if (filingAttempt && !assignment && (metadata?.FilingAttempt !== filingAttempt ||
          !smartCareIdentityMatches(metadata.FilingOperatorId, context.operator))) {
        stop("scope_denied", "document_editor", "SmartCare did not confirm ownership of the saved filing.");
      }
      const documentIds = smartCareSerializedDocumentIds(content);
      if (!smartCareResponseFieldsAgree(metadata, { DocumentId: documentId }) ||
          !smartCareResponseFieldsAgree(info, { DocumentId: documentId }) ||
          documentIds.some(id => id !== documentId)) {
        rejectResponseScope("document_editor");
      }
      if (!content.querySelector('input[id$="_Hidden_ClientId"]') || (!assignment && !documentIds.length) ||
          (assignment && !smartCareIdentityMatches(metadata?.ClientId, clientId)) ||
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
      const { account } = requireOperation(clientId, "document_editor");
      const optionalRevision = !assignment && account.operationEvidence.document_editor!.revisionDataset === "optional";
      const revision = !filingAttempt && optionalRevision && metadata.PageDataSetXml === undefined
        ? undefined : readSavedRevision(clientId, "document_editor", documentId, version, metadata.PageDataSetXml);
      return { diagnoses: readSmartCareDiagnosisGrid(content), revision };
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
      const rows = readSmartCareDiagnosisGrid(content);
      if (stagedFiling?.pendingId === item.id) {
        const expected = stagedFiling.rows;
        if (rows.length !== expected.length || rows.some((row, index) =>
          row.icd10 !== expected[index].icd10 || row.type !== expected[index].type || row.severity !== (expected[index].severity ?? ""))) {
          throw new SmartCareResponseError("The pending item's ordered diagnosis rows differ from the recorded rows.");
        }
        verifiedStagedPending = item;
      }
      return rows;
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

      const { diagnoses, revision } = await readSavedEditor(clientId, entry, filingAttempt);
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

    function pageReceipt(html: string) {
      return smartCarePageResponse(parseSmartCareHtml(html));
    }

    function requireStageReceipt(
      clientId: string, operation: "draft_new" | "grid_delete" | "grid_insert", html: string,
      identity: Record<string, string> = {},
    ) {
      const receipt = pageReceipt(html);
      requireReceiptIdentity(clientId, operation, receipt, { DocumentId: "0", ...identity });
      if (!smartCareResponseFieldsAgree(receipt, { UnsavedChangeId: "0" }) ||
          !smartCareResponseFieldsAgree(receipt.ObjectDocumentInformation, { UnsavedChangeId: "0" })) {
        rejectResponseScope(operation);
      }
      if ((assignment ? receipt.RequestProcessed !== true || !smartCareIdentityMatches(receipt.ClientId, clientId) ||
          !smartCareIdentityMatches(receipt.ScreenId, "978") || receipt.Action !== operations[operation].action ||
          Boolean(receipt.ErrorInfo || receipt.ErrorHTML)
        : receipt.RequestProcessed !== true || receipt.ErrorInfo !== "" || receipt.ErrorHTML !== "")) {
        throw new SmartCareResponseError("SmartCare did not confirm the staging request.");
      }
      return receipt;
    }

    function readNewDraft(clientId: string, html: string) {
      const operation = "draft_new";
      const receipt = requireStageReceipt(clientId, operation, html);
      const author = receipt.ObjectDocumentInformation?.Author;
      if (assignment && (!smartCareIdentityMatches(receipt.ClientId, clientId) ||
          !smartCareIdentityMatches(receipt.ObjectDocumentInformation?.DocumentId, "0") ||
          receipt.ScreenWithUnsavedChanges === "Y" || (receipt.UnsavedChangeId != null &&
            !smartCareIdentityMatches(receipt.UnsavedChangeId, "0")))) {
        rejectResponseScope(operation);
      }
      const dataset = smartCareEditorDataset(receipt.PageDataSetXml);
      const documents = dataset?.querySelectorAll(":root > Documents");
      const authors = documents?.[0]?.querySelectorAll(":scope > AuthorId");
      const expected = new Map(Object.entries({
        ClientId: clientId, ClinicId: (assignment ? smartCareAssignment : deployment)!.clinic, DocumentId: "0", AuthorId: context.operator,
        OperatorId: context.operator, HistoryId: context.historyId, ScreenId: "978", UnsavedChangeId: "0",
      }));
      if (dataset && [...dataset.querySelectorAll([...expected.keys()].join(", "))].some(field =>
        field.textContent !== expected.get(field.localName))) {
        rejectResponseScope(operation);
      }
      if (!smartCareResponseFieldsAgree(receipt, { AuthorId: context.operator }) ||
          !smartCareResponseFieldsAgree(receipt.ObjectDocumentInformation, { AuthorId: context.operator })) {
        rejectResponseScope(operation);
      }
      if (documents?.length !== 1 || authors?.length !== 1 || authors[0].textContent !== context.operator ||
          typeof author !== "string" || !author.trim() || /[=^\p{Cc}]/u.test(author)) {
        throw new SmartCareResponseError("SmartCare did not confirm the new draft and author for the selected chart.");
      }
      const copied = new Set<string>();
      for (const row of dataset!.querySelectorAll("DocumentDiagnosisCodes")) {
        const ids = row.querySelectorAll(":scope > DocumentDiagnosisCodeId");
        const versions = row.querySelectorAll(":scope > DocumentVersionId");
        const id = ids[0]?.textContent ?? "";
        if (row.parentElement !== dataset || ids.length !== 1 || !/^-[1-9]\d*$/.test(id) || copied.has(id) ||
            versions.length !== 1 || versions[0].textContent !== "-1") {
          throw new SmartCareResponseError("The copied diagnosis could not be identified as a row in the new draft.");
        }
        copied.add(id);
      }
      const assignmentTables = assignment ? Object.fromEntries([...dataset!.children]
        .filter(table => ["Documents", "DocumentVersions", "DocumentDiagnosis", "DocumentDiagnosisFactors"].includes(table.localName))
        .map(table => [table.localName, Object.fromEntries([...table.children].map(field => [field.localName, field.textContent]))])) : undefined;
      return { author, copied, assignmentTables };
    }

    function requireFiling(clientId: string) {
      for (const operation of assignment ? assignmentOperations :
        (Object.keys(operations) as SmartCareTransportOperation[]).filter(operation => operation !== "unsigned_validation")) {
        requireOperation(clientId, operation);
      }
      requireSavedOwnershipEvidence(clientId);
    }

    function filingScope(clientId: string): SmartCareFilingScope {
      const { deployment } = assertScope(clientId, "documents_list");
      return [deployment.origin, deployment.applicationBase, deployment.clinic, clientId, context.operator];
    }

    function chartConfirmation(clientId: string) {
      requireFiling(clientId);
      return JSON.stringify([filingScope(clientId), context]);
    }

    async function stageFiling(
      { clientId, diagnoses, mappings }: SmartCarePreparedInput, attempt: string,
      markAutosave: () => void, recordPending: (id: string) => void,
    ) {
      requireFiling(clientId);
      if (!latestDocuments || [...latestDocuments.values()].some(row => row.status === "In Progress") ||
          !(verifiedPendingEmpty || assignmentPendingReviewed) || stagedFiling || !filingToken.test(attempt) || !diagnoses.length) {
        stop("scope_denied", "draft_new", "The starting state is not verified for a new filing.");
      }
      const rows = diagnoses.map((row, index) => {
        const mapping = mappings.get(row.icd10);
        const severity = row.severity ?? "";
        if (!mapping || !icd10Pattern.test(row.icd10) ||
            !smartCareDiagnosisTypes.has(row.type) || !smartCareDiagnosisSeverities.has(severity)) {
          stop("scope_denied", "grid_insert", "The diagnosis rows do not match the approved filing.");
        }
        return {
          xml: diagnosisXml(row, mapping, index + 1),
          identity: { ICD10Code: row.icd10, DiagnosisOrder: String(index + 1), DiagnosisTypeText: row.type, SeverityText: severity },
        };
      });
      verifiedPendingEmpty = false;
      verifiedRestoreTarget = undefined;
      const historyId = context.historyId;
      const { author, copied, assignmentTables } = readNewDraft(clientId, await dispatch(clientId, "draft_new", {
        ajaxRequest: "true", historyId, requestParametersValues: `NoteType=0^${navigation}^CDAGProgramId=0`,
      }));
      for (const id of copied) {
        const html = await dispatch(clientId, "grid_delete", {
          ...gridTarget, PrimaryKeyValue: id, dataGridID: "CustomGrid", historyId,
          gridSourceFilter: "IsNull(RecordDeleted,'N')<>'Y'", DFACommonControlId: "",
        });
        requireStageReceipt(clientId, "grid_delete", html, { PrimaryKeyValue: id, DocumentVersionId: "-1" });
      }
      for (const row of rows) {
        const html = await dispatch(clientId, "grid_insert", {
          ...gridTarget, ajaxRequest: "true", xmlstring: row.xml, PrimaryKeyValue: "", GridDivName: "InsertGrid",
          dataGridID: "undefined", gridSourceFilter: "", CurrentBannerTabIndex: context.bannerTab, historyId, gridSortOrder: "",
        });
        requireStageReceipt(clientId, "grid_insert", html, { ...row.identity, DocumentVersionId: "-1" });
      }
      requireOperation(clientId, "autosave");
      markAutosave();
      await dispatch(clientId, "autosave", {
        UnsavedChangesXML: JSON.stringify({ DataSetDocumentMaster: {
          ...(assignmentTables ?? { Documents: { AuthorId: context.operator } }), ...namespaces,
        } }),
        UnsavedChangeId: "0", TableList: "DocumentDiagnosis,DocumentDiagnosisFactors", callBackFunctionName: "",
        CustomScreenFilters: `${filingReference}=${attempt}`, ParentChildXML: "null", CurrentTabId: context.bannerTab, xml2jsonSuccess: "Y",
      }, text => {
        if (assignment) requireOperation(clientId, "autosave");
        const receipt = parseSmartCareObject(text);
        const pendingId = String(receipt.UnsavedChangeId);
        requireReceiptIdentity(clientId, "autosave", receipt, { FilingAttempt: attempt, DocumentId: "0", UnsavedChangeId: pendingId });
        if (!positiveId.test(pendingId) || (assignment ? Boolean(receipt.Error || receipt.DSXmlMergeError) :
          receipt.Error !== "" || receipt.DSXmlMergeError !== "")) {
          throw new SmartCareResponseError("SmartCare did not confirm the pending draft.");
        }
        recordPending(pendingId);
        stagedFiling = Object.freeze({ attempt, pendingId, author, rows: diagnoses.map(row => ({ ...row })) });
      });
    }

    async function saveFiling(
      clientId: string, item: SmartCarePendingItem, attempt: string,
      markSave: () => void, recordSave: (receipt: SmartCareSavedReceipt) => Promise<void>,
    ) {
      const operation = "unsigned_save";
      requireOperation(clientId, operation);
      requireOperation(clientId, "draft_delete");
      // The server must bind the exact staged contents to the pending ID when applying this update.
      const staged = stagedFiling;
      const starting = latestDocuments;
      if (!starting || !staged || staged.attempt !== attempt || item !== verifiedStagedPending ||
          item !== lastPending[0] || lastPending.length !== 1 ||
          item.id !== staged.pendingId || item.screen !== "978" || item.documentId !== "0" || (item.token && item.token !== attempt)) {
        stop("scope_denied", operation, "The pending draft is not verified for this filing.");
      }
      lastPending = [];
      stagedFiling = undefined;
      verifiedStagedPending = undefined;
      markSave();
      await dispatch(clientId, operation, {
        ajaxRequest: "true", '"': "", TabIndex: "0", historyId: context.historyId,
        xmlString: JSON.stringify({ DataSetDocumentMaster: namespaces }), BrowserWindowTimeStamp: context.timestamp!,
        xml2jsonSuccess: "Y", DFATabIndex: "undefined",
        requestParametersValues: [
          `UnsavedChangeId=${staged.pendingId}`, `documentId=0^${navigation}`, "IsRecordExistForProxy=0",
          `newAuhorId=${context.operator}`, `newauthorname=${staged.author}`, "associatedNoteScreenId=0",
          "KeyScreenTabName=", "checkForWarnings=1", "ActionSignOrComplete=true",
        ].join("^"),
      }, async text => {
        if (assignment) requireOperation(clientId, operation);
        const receipt = pageReceipt(text);
        const info = receipt.ObjectDocumentInformation;
        const documentId = String(info?.DocumentId ?? "");
        const documentVersion = String(receipt.DocumentVersion ?? (assignment
          ? smartCareDraftRevision(smartCareEditorDataset(receipt.PageDataSetXml), documentId)?.number ?? "" : ""));
        const receiptPendingId = assignment && smartCareIdentityMatches(receipt.UnsavedChangeId, "0") ? "0" : staged.pendingId;
        requireReceiptIdentity(clientId, operation, receipt, {
          FilingAttempt: attempt, UnsavedChangeId: receiptPendingId, DocumentId: documentId,
        });
        const { ValidationInfoHTML, WarningInfoHTML, ErrorInfo, ErrorHTML } = receipt;
        const reports = [ValidationInfoHTML, WarningInfoHTML, ErrorInfo, ErrorHTML];
        if ((assignment ? receipt.RequestProcessed === false || !smartCareIdentityMatches(receipt.ClientId, clientId) ||
            !reports.every(value => value == null || typeof value === "string") :
            receipt.RequestProcessed !== true || ErrorInfo !== "" || ErrorHTML !== "" ||
            !reports.every(value => typeof value === "string")) ||
            !smartCareIdentityMatches(info?.DocumentId, documentId)) {
          throw new SmartCareResponseError("SmartCare did not establish successful unsigned validation.");
        }
        if (documentId === "0" && (assignment || documentVersion === "0" && info.CurrentVersionStatusName === "New") &&
            Boolean(ValidationInfoHTML || (assignment && ErrorInfo))) {
          await recordSave({ documentId: "0" });
          return;
        }
        const revision = positiveId.test(documentId) && positiveId.test(documentVersion) &&
          info.CurrentVersionStatusName === "In Progress" && !starting.has(documentId)
          ? readSavedRevision(clientId, operation, documentId, documentVersion, receipt.PageDataSetXml) : undefined;
        if (!revision) throw new SmartCareResponseError("SmartCare did not establish successful unsigned validation.");
        await recordSave({ documentId, documentVersion, revision,
          validationPassed: reports.every(value => value === "" || assignment && value == null) });
      });
    }

    function assignmentPendingReview(clientId: string, reviewed: boolean) {
      assertScope(clientId, "pending_editor");
      if (!assignment || !reviewed) return;
      const count = document.querySelector("#UnsavedChangesCount")?.textContent?.trim();
      const links = [...document.querySelectorAll('a[onclick^="OpenUnsavedChangesDocument("]')];
      if (count === undefined || (count !== "" && !/^\d+$/.test(count)) || Number(count) !== links.length) return;
      const pending: SmartCarePendingItem[] = [];
      for (const link of links) {
        const match = link.getAttribute("onclick")?.match(pendingLink);
        if (!match) return;
        if (match[2] !== clientId) continue;
        if (match[3] !== clientId) return;
        const [, screen, , , linkedDocument, id, documentId, filters] = match;
        if (linkedDocument !== "0" && documentId !== "0" && linkedDocument !== documentId) return;
        const token = filters?.match(/PsyrinFilingAttempt%3D([a-f0-9-]+)/i)?.[1];
        pending.push(Object.freeze({ screen, id, documentId: documentId === "0" ? linkedDocument : documentId, token }));
      }
      lastPending = pending;
      verifiedPendingEmpty = pending.length === 0;
      return pending;
    }

    return Object.freeze({
      context,
      assignment,
      filingScope,
      chartConfirmation,
      requireConfirmedChart(clientId: string, confirmation: string) {
        if (chartConfirmation(clientId) !== confirmation) {
          stop("scope_denied", "draft_new", "The chart or Flag Alert confirmation must be renewed.");
        }
      },
      readChartDocuments,
      readChartPending,
      readPendingEditor,
      assignmentPendingReview,
      confirmAssignmentPendingReview(clientId: string, reviewed: boolean) {
        if (!assignment) return;
        assertScope(clientId, "draft_new");
        const pending = assignmentPendingReview(clientId, true);
        if (pending?.length) {
          stop("scope_denied", "draft_new", "SmartCare shows unresolved pending work on this chart.");
        }
        assignmentPendingReviewed = pending?.length === 0 || reviewed;
        if (!assignmentPendingReviewed) {
          stop("scope_denied", "draft_new", "Review Unsaved Changes in SmartCare for this chart before filing.");
        }
      },
      assignmentPendingItem(clientId: string, expectedPendingId: string) {
        requireOperation(clientId, "pending_editor");
        if (!assignment || !stagedFiling || stagedFiling.pendingId !== expectedPendingId) rejectResponseScope("pending_editor");
        const item = Object.freeze({ screen: "978", id: stagedFiling.pendingId, documentId: "0", token: stagedFiling.attempt });
        lastPending = [item];
        return item;
      },
      async validateAssignmentDraft(clientId: string, document: SmartCareDocument) {
        const operation = "unsigned_validation";
        requireOperation(clientId, operation);
        if (!assignment || latestDocuments?.get(document.documentId) !== document || document.status !== "In Progress") {
          rejectResponseScope(operation);
        }
        const result = pageReceipt(await dispatch(clientId, operation, {
          ajaxRequest: "true", historyId: context.historyId,
          requestParametersValues: `documentId=${document.documentId}^${navigation}^noteType=0`,
        }));
        return smartCareIdentityMatches(result.ClientId, clientId) && smartCareIdentityMatches(result.HistoryId, context.historyId) &&
          smartCareIdentityMatches(result.ScreenId, "978") && result.Action === "validatedocument" && result.RequestProcessed === true &&
          smartCareIdentityMatches(result.UnsavedChangeId, "0") &&
          [result.ValidationInfoHTML, result.WarningInfoHTML, result.ErrorInfo, result.ErrorHTML].every(value => value === "" || value === null);
      },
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
          requestParametersValues: `documentId=${document.documentId}^UnsavedChangeId=0^${navigation}`,
        });
        const receipt = pageReceipt(html);
        if (assignment) {
          if (!smartCareIdentityMatches(receipt.ClientId, clientId) || receipt.Action !== "deletedocument") rejectResponseScope(operation);
        } else {
          requireReceiptIdentity(clientId, operation, receipt, { DocumentId: document.documentId, DocumentVersion: document.version });
        }
        if (receipt.RequestProcessed !== true || (assignment ? Boolean(receipt.ErrorInfo || receipt.ErrorHTML) :
            receipt.ErrorInfo !== "" || receipt.ErrorHTML !== "")) {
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
      stageFiling,
      saveFiling,
      permits(clientId: string, operation: SmartCareOperation) {
        const { account } = assertScope(clientId, operation);
        return permitsOperation(account, clientId, operation);
      },
      requireFiling,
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

function collectSmartCareDocuments(grid: Element, documents: Map<string, SmartCareDocument>, seenIds: Set<string>, assignment = false) {
  for (const link of grid.querySelectorAll<HTMLElement>(".GridLinks, [onclick]")) {
    const handler = link.getAttribute("onclick") ?? "";
    const sandboxRecord = assignment && handler.match(/^\s*OpenSelectedDocument\('\/AppleseedSmartcareTrain\/',\s*'?(\d+)'?,\s*'?([1-9]\d*)'?\s*,\s*'?(?:0|[1-9]\d*)'?\s*,\s*'([YN])'\);?\s*$/);
    if (sandboxRecord && sandboxRecord[3] === "Y") continue;
    const record = sandboxRecord || handler.match(/^\s*(?:return\s+)?OpenDocument\s*\(\s*\d+\s*,\s*(\d+)\s*,\s*([1-9]\d*)\s*,/);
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
  if (xml.doctype || xml.documentElement.localName !== "DataSetDocumentMaster") {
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
  function readField(record: Element, name: string) {
    const fields = record.querySelectorAll(`:scope > ${name}`);
    if (fields.length === 1 && !fields[0].children.length) return fields[0].textContent;
  }
  if (readField(document, "DocumentId") !== documentId || readField(version, "DocumentId") !== documentId) return;
  const number = readField(version, "RevisionNumber");
  const versionId = readField(version, "DocumentVersionId");
  const modified = [readField(document, "ModifiedDate"), readField(version, "ModifiedDate")];
  if (number && /^[1-9]\d*$/.test(number) && versionId && /^[1-9]\d*$/.test(versionId) && modified.every(date => date?.trim())) {
    return { number, identity: JSON.stringify([versionId, number, ...modified]) };
  }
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
