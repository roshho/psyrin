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
    operationEvidence: Readonly<Partial<Record<SmartCareOperation, string>>>;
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
  const supportedOperations: readonly SmartCareOperation[] = ["catalog_lookup"];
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
          !document.querySelector<HTMLInputElement>("#ctl00_hiddenFieldHistoryXML")?.value) {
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
      return deployment;
    }

    function isApprovedOperation(account: SmartCareDeploymentApproval["accounts"][string], operation: SmartCareOperation) {
      return supportedOperations.includes(operation) && Object.hasOwn(operations, operation) &&
        Object.hasOwn(account.operationEvidence, operation) && Boolean(account.operationEvidence[operation]);
    }

    async function dispatch(
      clientId: string, operation: SmartCareOperation, fields: Record<string, string>,
      recordReceipt?: (text: string) => void,
    ) {
      const deployment = requireOperation(clientId, operation);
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

    return Object.freeze({
      context,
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
        if (operation === "catalog_lookup") {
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

function smartCarePageResponse(page: Document | DocumentFragment) {
  const field = page.querySelector<HTMLInputElement>('input[id$="_HiddenFieldPageResponse"]');
  const data = field?.value.match(/^##STARTPAGERESPONSEVALUE##([\s\S]+)##ENDPAGERESPONSEVALUE##$/);
  if (!data) throw new SmartCareResponseError("SmartCare did not return the page metadata.");
  return parseSmartCareObject(data[1]);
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

async function readSmartCareScreen(
  run: SmartCareRun, clientId: string, operation: SmartCareOperation, parameters: Record<string, string>,
) {
  run.requireOperation(clientId, operation);
  const history = document.querySelector<HTMLInputElement>("#ctl00_hiddenFieldHistoryXML")!.value;
  const html = await run.post(clientId, operation, {
    ajaxRequest: "true", TabIndex: "0", historyId: run.context.historyId, containerChanged: "true",
    hiddenFieldApplicationHistoryXML: history, CurrentBannerTabIndex: run.context.bannerTab, ...parameters,
  });
  return { html, page: new DOMParser().parseFromString(html, "text/html") };
}

function cellText(row: HTMLTableRowElement, index: number): string {
  const text = row.cells[index]?.textContent;
  if (text == null) throw new SmartCareResponseError("SmartCare returned a grid row with missing columns.");
  return text.trim();
}

async function readSmartCareDiagnosisEditor(
  run: SmartCareRun, clientId: string, documentId: string, pendingId?: string,
) {
  const chart = `clientId=${clientId}^clientName=${run.context.clientName}`;
  const pending = pendingId ? `UnsavedChangeId=${pendingId}^DocumentNavigationName=Diagnosis Document^` : "";
  const { html, page } = await readSmartCareScreen(
    run, clientId, pendingId ? "pending_editor" : "document_editor", {
      DFATabIndex: "undefined", requestParametersValues: `${pending}DocumentId=${documentId}^MoreDetail=N^${chart}`,
    },
  );
  const client = page.querySelector<HTMLInputElement>('input[id$="_Hidden_ClientId"]')?.value;
  const actualId = html.match(/\\u003cDocumentId\\u003e(\d+)\\u003c\/DocumentId\\u003e/)?.[1];
  if (client !== clientId || (!pendingId && actualId !== documentId)) {
    throw new SmartCareResponseError("The editor response did not identify the requested client and document.");
  }
  const metadata = smartCarePageResponse(page);
  const document = metadata.ObjectDocumentInformation;
  if (metadata.ErrorInfo || metadata.ErrorHTML) throw new SmartCareResponseError("SmartCare could not load the diagnosis editor.");
  if (String(document?.DocumentId) !== documentId) {
    throw new SmartCareResponseError("The editor response did not identify the requested client and document.");
  }
  if (pendingId) {
    if (String(metadata.ClientId) !== clientId || String(metadata.UnsavedChangeId) !== pendingId ||
        metadata.ScreenWithUnsavedChanges !== "Y") {
      throw new SmartCareResponseError("SmartCare did not load the requested pending edit.");
    }
  } else {
    if (metadata.ScreenWithUnsavedChanges === "Y" || Number(metadata.UnsavedChangeId ?? 0) !== 0) {
      throw new SmartCareResponseError("The editor loaded pending work instead of the saved draft.");
    }
    if (document.CurrentVersionStatusName !== "In Progress") {
      throw new SmartCareResponseError("The editor response did not confirm the document is In Progress.");
    }
  }
  const diagnoses = [...page.querySelectorAll<HTMLTableRowElement>(
    'tr[id*="_DiagnosisDocumentTabPage_"][id*="_GridViewInsert_DXDataRow"]',
  )].map(row => ({ icd10: cellText(row, 4), type: cellText(row, 9), severity: cellText(row, 10) }));
  return { metadata, diagnoses };
}

function smartCareDraftRevision(data: unknown, documentId: string) {
  if (typeof data !== "string") return;
  const xml = new DOMParser().parseFromString(data, "application/xml");
  const version = xml.querySelector("DataSetDocumentMaster > DocumentVersions");
  const document = xml.querySelector("DataSetDocumentMaster > Documents");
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

  const chart = `clientId=${id}^clientName=${run.context.clientName}`;

  function listDocuments(page: Document, expectEmpty = false): SmartCareDocument[] {
    const grid = page.getElementById("GridViewDocumentListRadGrid");
    if (!grid) throw new SmartCareResponseError("SmartCare did not return the Documents grid.");
    const documents: SmartCareDocument[] = [];
    for (const link of grid.querySelectorAll<HTMLElement>(".GridLinks, [onclick]")) {
      const handler = link.getAttribute("onclick") ?? "";
      const diagnosisScreen = /,\s*978\s*,/.test(handler);
      const isDiagnosis = diagnosisScreen || link.title.trim() === "Diagnosis Document" ||
        link.textContent?.trim() === "Diagnosis Document";
      const row = link.closest("tr");
      if (expectEmpty && row && (isDiagnosis || /\bOpenDocument\s*\(\s*\d+\s*,\s*\d+\s*,\s*[1-9]\d*\s*,/.test(handler))) {
        throw new SmartCareResponseError("SmartCare Documents pagination reports zero pages for a grid containing saved documents.");
      }
      if (!isDiagnosis) continue;

      const documentId = handler.match(/,\s*978\s*,\s*([1-9]\d*)\s*,/)?.[1];
      if (!documentId || !row) throw new SmartCareResponseError("SmartCare returned an unrecognized Diagnosis Document link.");
      const status = cellText(row, 3);
      const version = cellText(row, 4);
      if (!status || !version) throw new SmartCareResponseError("SmartCare did not return the Diagnosis Document status or version.");
      documents.push({ documentId, status, version });
    }
    return documents;
  }

  async function listAllDates(): Promise<SmartCareDocument[]> {
    const documents = new Map<string, SmartCareDocument>();
    let pageCount = 1;
    for (let index = 0; index < pageCount; index++) {
      const filters = [
        "ClinicianName=0", "HiddenFieldAutoSearchStaffId=", "StaffName=", "category=", "DocumentNavigationId=",
        "BannerName=", "Status=1", "DueDays=10", "DocumentsCategory=", "CustomFilter=18", "DateFilter=112",
        "IncludeErroredDocument=N", "FromDate=", "ToDate=", "IncludeExternalDocument=N", "sortExpression=EffectiveDate desc",
        `currentPage=${index}`, "ListpageState=E",
      ];
      const result = await readSmartCareScreen(run, id, "documents_page", {
        TabIndex: "", UCName: "/ActivityPages/Client/ListPages/DocumentList.ascx",
        VerboseData: "undefined", containerChanged: "undefined", requestParametersValues: `filterValues=${filters.join("#")}`,
      });
      const count = result.html.match(/\bdxo\.pageCount=(\d+);/)?.[1];
      const position = result.html.match(/\bdxo\.pageIndex=(\d+);/)?.[1];
      if (String(smartCarePageResponse(result.page).ClientId) !== id || position !== String(index) || count === undefined ||
          (index > 0 && Number(count) !== pageCount)) {
        throw new SmartCareResponseError("SmartCare did not confirm the chart and Documents pagination.");
      }
      pageCount = Number(count);
      for (const entry of listDocuments(result.page, pageCount === 0)) {
        if (documents.has(entry.documentId)) throw new SmartCareResponseError("The Documents list changed during pagination.");
        documents.set(entry.documentId, entry);
      }
    }
    return [...documents.values()];
  }

  async function readDocuments() {
    const list = await readSmartCareScreen(run, id, "documents_list", {
      UCName: "",
      VerboseData: "",
      requestParametersValues: `DocumentNavigationName=Documents^${chart}`,
    });
    return allDates ? listAllDates() : listDocuments(list.page);
  }

  try {
    const documents = await readDocuments();
    if (!targetDocument) return { status: "listed", clientId: id, documents };

    const entry = documents.find(item => item.documentId === targetDocument);
    if (!entry) return { status: "not_in_list_response", clientId: id, documentId: targetDocument, documents };
    if (entry.status !== "In Progress") return { status: "not_in_progress", clientId: id, document: entry };

    const { metadata, diagnoses: rows } = await readSmartCareDiagnosisEditor(run, id, targetDocument);
    // The editor confirms identity, status and rows. Confirm the version against a fresh Documents list.
    const confirmedDocuments = await readDocuments();
    const confirmed = confirmedDocuments.find(item => item.documentId === targetDocument);
    if (!confirmed || confirmed.status !== entry.status || confirmed.version !== entry.version) {
      throw new SmartCareResponseError("The Diagnosis Document status or version changed between the Documents list and editor reads.");
    }
    const readback = { clientId: id, document: confirmed, diagnoses: rows };
    if (!diagnoses) {
      const revision = smartCareDraftRevision(metadata.PageDataSetXml, targetDocument);
      return { status: "read", ...readback, documents: confirmedDocuments, ...(revision ? { revision } : {}) };
    }

    const match = rows.length === diagnoses.length && rows.every((actual, index) => {
      const expected = diagnoses[index];
      return actual.icd10 === expected.icd10.trim().toUpperCase() && actual.type === expected.type &&
        actual.severity === (expected.severity ?? "");
    });
    return { status: match ? "verified" : "mismatch", ...readback };
  } catch (error) {
    if (error instanceof SmartCareContextError) return error.failure;
    const reason = error instanceof SmartCareResponseError ? error.message : "The SmartCare readback could not be confirmed.";
    return { status: "readback_failed", clientId: id, documentId: targetDocument, reason };
  }
}
