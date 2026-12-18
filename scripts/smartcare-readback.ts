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
  | { status: "invalid_input" | "session_unavailable" | "wrong_client"; reason: string }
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
declare var smartCareReadback: (input?: SmartCareReadbackInput | null, trace?: SmartCareTrace) => Promise<SmartCareReadbackResult>;

var SmartCareContextError = class extends Error {
  constructor(readonly status: "session_unavailable" | "wrong_client", reason: string) {
    super(reason);
  }
};

function smartCareContext() {
  return {
    timestamp: document.querySelector<HTMLInputElement>("#BrowserWindowTimeStamp")?.value,
    historyId: String(globalThis.CurrentHistoryId ?? ""),
    bannerTab: String(globalThis.globalBannerTabIndex ?? ""),
    operator: String(globalThis.ApplicationLoggedInUserID ?? ""),
    clientName: globalThis.CurrentClientName,
  };
}

function assertSmartCareContext(context: ReturnType<typeof smartCareContext>, clientId: string, activity: string) {
  const current = smartCareContext();
  if (!context.timestamp || current.timestamp !== context.timestamp || current.operator !== context.operator ||
      !location.pathname.endsWith("/AppleseedSmartcareTrain/BasePages/Application.aspx")) {
    throw new SmartCareContextError("session_unavailable", `The SmartCare browser session changed during ${activity}.`);
  }
  if (String(globalThis.ClientID) !== clientId || current.historyId !== context.historyId ||
      current.bannerTab !== context.bannerTab || current.clientName !== context.clientName) {
    throw new SmartCareContextError("wrong_client", `The open SmartCare chart changed during ${activity}.`);
  }
}

function smartCarePageResponse(page: Document) {
  const field = page.querySelector<HTMLInputElement>('input[id$="_HiddenFieldPageResponse"]');
  const data = field?.value.match(/^##STARTPAGERESPONSEVALUE##([\s\S]+)##ENDPAGERESPONSEVALUE##$/);
  if (!data) throw new Error("SmartCare did not return the page metadata.");
  return JSON.parse(data[1]);
}

async function readSmartCareScreen(
  context: ReturnType<typeof smartCareContext>, clientId: string, path: string,
  query: Record<string, string>, parameters: Record<string, string>, trace?: SmartCareTrace,
) {
  const history = document.querySelector<HTMLInputElement>("#ctl00_hiddenFieldHistoryXML")?.value;
  if (!history) throw new SmartCareContextError("session_unavailable", "SmartCare did not identify the active page.");
  const url = new URL(path, location.href);
  url.search = new URLSearchParams(query).toString();
  const html = await smartCarePost(url, {
    action: "", ajaxRequest: "true", TabIndex: "0", historyId: context.historyId, containerChanged: "true",
    hiddenFieldApplicationHistoryXML: history, CurrentBannerTabIndex: context.bannerTab, ...parameters,
  }, () => assertSmartCareContext(context, clientId, "readback"), { trace });
  return { html, page: new DOMParser().parseFromString(html, "text/html") };
}

function cellText(row: HTMLTableRowElement, index: number): string {
  const text = row.cells[index]?.textContent;
  if (text == null) throw new Error("SmartCare returned a grid row with missing columns.");
  return text.trim();
}

async function readSmartCareDiagnosisEditor(
  context: ReturnType<typeof smartCareContext>, clientId: string, documentId: string,
  { pendingId, trace }: { pendingId?: string; trace?: SmartCareTrace } = {},
) {
  const chart = `clientId=${clientId}^clientName=${context.clientName}`;
  const pending = pendingId ? `UnsavedChangeId=${pendingId}^DocumentNavigationName=Diagnosis Document^` : "";
  const { html, page } = await readSmartCareScreen(
    context, clientId, "Documents.aspx", { scId: "978", isExternalURL: "false" }, {
      DFATabIndex: "undefined", requestParametersValues: `${pending}DocumentId=${documentId}^MoreDetail=N^${chart}`,
    }, trace,
  );
  const client = page.querySelector<HTMLInputElement>('input[id$="_Hidden_ClientId"]')?.value;
  const actualId = html.match(/\\u003cDocumentId\\u003e(\d+)\\u003c\/DocumentId\\u003e/)?.[1];
  if (client !== clientId || (!pendingId && actualId !== documentId)) {
    throw new Error("The editor response did not identify the requested client and document.");
  }
  const metadata = smartCarePageResponse(page);
  const document = metadata.ObjectDocumentInformation;
  if (metadata.ErrorInfo || metadata.ErrorHTML) throw new Error("SmartCare could not load the diagnosis editor.");
  if (String(document?.DocumentId) !== documentId) {
    throw new Error("The editor response did not identify the requested client and document.");
  }
  if (pendingId) {
    if (String(metadata.ClientId) !== clientId || String(metadata.UnsavedChangeId) !== pendingId ||
        metadata.ScreenWithUnsavedChanges !== "Y") {
      throw new Error("SmartCare did not load the requested pending edit.");
    }
  } else {
    if (metadata.ScreenWithUnsavedChanges === "Y" || Number(metadata.UnsavedChangeId ?? 0) !== 0) {
      throw new Error("The editor loaded pending work instead of the saved draft.");
    }
    if (document.CurrentVersionStatusName !== "In Progress") {
      throw new Error("The editor response did not confirm the document is In Progress.");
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
    return smartCarePageResponse(new DOMParser().parseFromString(text, "text/html")).ErrorInfo === "SessionExpired";
  } catch {
    return false;
  }
}

async function smartCarePost(
  url: URL, body: Record<string, string>, assertContext: () => void,
  { trace, recordReceipt }: { trace?: SmartCareTrace; recordReceipt?: (text: string) => void } = {},
) {
  assertContext();
  let response: Response;
  let text: string;
  let sessionUnavailable: boolean;
  const started = trace ? performance.now() : 0;
  try {
    response = await fetch(url, {
      method: "POST", credentials: "same-origin", headers: { "X-Requested-With": "XMLHttpRequest" },
      body: new URLSearchParams(body), signal: AbortSignal.timeout(15000),
    });
    const returnedUrl = new URL(response.url);
    sessionUnavailable = response.status === 401 || response.status === 403 || response.redirected ||
      returnedUrl.origin !== url.origin || returnedUrl.pathname !== url.pathname;
    text = sessionUnavailable ? "" : await response.text();
  } finally {
    if (trace) {
      const action = url.searchParams.get("FunctionName") || body.action;
      const operation = url.pathname.split("/").at(-1) ?? "";
      trace.recordRequest(action ? `${operation} · ${action}` : operation, performance.now() - started);
    }
  }
  try {
    if (sessionUnavailable ||
        /there may be another session that is active/i.test(text) || (/Enter Username/i.test(text) && /Enter Password/i.test(text))) {
      throw new SmartCareContextError("session_unavailable", "SmartCare returned a sign-in or active-session warning.");
    }
    if (smartCareSessionExpired(text)) {
      throw new SmartCareContextError("session_unavailable", "SmartCare reported that the session expired.");
    }
    if (!response.ok) throw new Error(`SmartCare returned HTTP ${response.status}.`);
    // Retain a received write receipt even if the tab changed while SmartCare handled the request.
    recordReceipt?.(text);
  } finally {
    assertContext();
  }
  return text;
}

// Compile with npm run build, then paste dist/smartcare-readback.js into the training app console.
globalThis.smartCareReadback = async function smartCareReadback(input, trace) {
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

  const history = document.querySelector<HTMLInputElement>("#ctl00_hiddenFieldHistoryXML");
  const context = smartCareContext();
  const { timestamp, clientName, historyId, bannerTab } = context;
  if (!location.pathname.endsWith("/AppleseedSmartcareTrain/BasePages/Application.aspx") ||
      !history?.value || !timestamp || !historyId || historyId === "0" || !bannerTab) {
    return { status: "session_unavailable", reason: "Open the signed-in SmartCare training app." };
  }
  if (String(globalThis.ClientID) !== id || typeof clientName !== "string" || !clientName || clientName.includes("^")) {
    return { status: "wrong_client", reason: "Open the requested client chart before running readback." };
  }

  const chart = `clientId=${id}^clientName=${clientName}`;

  function readScreen(path: string, query: Record<string, string>, parameters: Record<string, string>) {
    return readSmartCareScreen(context, id, path, query, parameters, trace);
  }

  function listDocuments(page: Document, expectEmpty = false): SmartCareDocument[] {
    const grid = page.getElementById("GridViewDocumentListRadGrid");
    if (!grid) throw new Error("SmartCare did not return the Documents grid.");
    const documents: SmartCareDocument[] = [];
    for (const link of grid.querySelectorAll<HTMLElement>(".GridLinks, [onclick]")) {
      const handler = link.getAttribute("onclick") ?? "";
      const diagnosisScreen = /,\s*978\s*,/.test(handler);
      const isDiagnosis = diagnosisScreen || link.title.trim() === "Diagnosis Document" ||
        link.textContent?.trim() === "Diagnosis Document";
      const row = link.closest("tr");
      if (expectEmpty && row && (isDiagnosis || /\bOpenDocument\s*\(\s*\d+\s*,\s*\d+\s*,\s*[1-9]\d*\s*,/.test(handler))) {
        throw new Error("SmartCare Documents pagination reports zero pages for a grid containing saved documents.");
      }
      if (!isDiagnosis) continue;

      const documentId = handler.match(/,\s*978\s*,\s*([1-9]\d*)\s*,/)?.[1];
      if (!documentId || !row) throw new Error("SmartCare returned an unrecognized Diagnosis Document link.");
      const status = cellText(row, 3);
      const version = cellText(row, 4);
      if (!status || !version) throw new Error("SmartCare did not return the Diagnosis Document status or version.");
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
      const result = await readScreen("List.aspx", { isPopUp: "False", scId: "5", isExternalURL: "false" }, {
        action: "FilterListPageData", TabIndex: "", UCName: "/ActivityPages/Client/ListPages/DocumentList.ascx",
        VerboseData: "undefined", containerChanged: "undefined", requestParametersValues: `filterValues=${filters.join("#")}`,
      });
      const count = result.html.match(/\bdxo\.pageCount=(\d+);/)?.[1];
      const position = result.html.match(/\bdxo\.pageIndex=(\d+);/)?.[1];
      if (String(smartCarePageResponse(result.page).ClientId) !== id || position !== String(index) || count === undefined ||
          (index > 0 && Number(count) !== pageCount)) {
        throw new Error("SmartCare did not confirm the chart and Documents pagination.");
      }
      pageCount = Number(count);
      for (const entry of listDocuments(result.page, pageCount === 0)) {
        if (documents.has(entry.documentId)) throw new Error("The Documents list changed during pagination.");
        documents.set(entry.documentId, entry);
      }
    }
    return [...documents.values()];
  }

  async function readDocuments() {
    const list = await readScreen("List.aspx", { isPopUp: "null", scId: "5", isExternalURL: "false" }, {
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

    const { metadata, diagnoses: rows } = await readSmartCareDiagnosisEditor(context, id, targetDocument, { trace });
    // The editor confirms identity, status and rows. Confirm the version against a fresh Documents list.
    const confirmedDocuments = await readDocuments();
    const confirmed = confirmedDocuments.find(item => item.documentId === targetDocument);
    if (!confirmed || confirmed.status !== entry.status || confirmed.version !== entry.version) {
      throw new Error("The Diagnosis Document status or version changed between the Documents list and editor reads.");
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
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof SmartCareContextError) return { status: error.status, reason };
    return { status: "readback_failed", clientId: id, documentId: targetDocument, reason };
  }
};
