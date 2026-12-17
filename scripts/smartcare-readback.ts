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
  | { status: "read" | "verified" | "mismatch"; clientId: string; document: SmartCareDocument;
      diagnoses: SmartCareStoredDiagnosis[] }
  | { status: "readback_failed"; clientId: string; documentId?: string; reason: string };

declare var CurrentClientName: string | undefined;
declare var ClientID: number | string | undefined;
declare var CurrentHistoryId: number | string | undefined;
declare var globalBannerTabIndex: number | string | undefined;
declare var smartCareReadback: (input?: SmartCareReadbackInput | null) => Promise<SmartCareReadbackResult>;

// Compile with npm run build, then paste dist/smartcare-readback.js into the training app console.
globalThis.smartCareReadback = async function smartCareReadback(input) {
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
  const timestamp = document.querySelector<HTMLInputElement>("#BrowserWindowTimeStamp")?.value;
  const clientName = globalThis.CurrentClientName;
  const historyId = globalThis.CurrentHistoryId;
  const bannerTab = globalThis.globalBannerTabIndex;
  if (!location.pathname.endsWith("/AppleseedSmartcareTrain/BasePages/Application.aspx") ||
      !history?.value || !timestamp || !historyId || bannerTab == null) {
    return { status: "session_unavailable", reason: "Open the signed-in SmartCare training app." };
  }
  if (String(globalThis.ClientID) !== id || typeof clientName !== "string" || !clientName || clientName.includes("^")) {
    return { status: "wrong_client", reason: "Open the requested client chart before running readback." };
  }

  const common = {
    action: "",
    ajaxRequest: "true",
    TabIndex: "0",
    historyId: String(historyId),
    containerChanged: "true",
    hiddenFieldApplicationHistoryXML: history.value,
    CurrentBannerTabIndex: String(bannerTab),
  };
  const chart = `clientId=${id}^clientName=${clientName}`;

  class ReadbackContextError extends Error {
    constructor(readonly status: "session_unavailable" | "wrong_client", reason: string) {
      super(reason);
    }
  }

  function assertContext() {
    if (document.querySelector<HTMLInputElement>("#BrowserWindowTimeStamp")?.value !== timestamp) {
      throw new ReadbackContextError("session_unavailable", "The SmartCare browser session changed during readback.");
    }
    if (String(globalThis.ClientID) !== id || globalThis.CurrentHistoryId !== historyId) {
      throw new ReadbackContextError("wrong_client", "The open SmartCare chart changed during readback.");
    }
  }

  async function readScreen(path: string, query: Record<string, string>, parameters: Record<string, string>) {
    assertContext();
    const url = new URL(path, location.href);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: new URLSearchParams({ ...common, ...parameters }),
      signal: AbortSignal.timeout(15000),
    });
    const html = await response.text();
    assertContext();
    const page = new DOMParser().parseFromString(html, "text/html");
    const returnedUrl = new URL(response.url);
    const loginFields = page.querySelector('input[placeholder="Enter Username"]') &&
      page.querySelector('input[type="password"][placeholder="Enter Password"]');
    if (response.status === 401 || response.status === 403 || returnedUrl.origin !== url.origin ||
        returnedUrl.pathname !== url.pathname || loginFields ||
        /there may be another session that is active/i.test(page.body.textContent)) {
      throw new ReadbackContextError("session_unavailable", "SmartCare returned a sign-in or active-session warning.");
    }
    if (!response.ok) throw new Error(`SmartCare returned HTTP ${response.status}.`);
    return { html, page };
  }

  function cellText(row: HTMLTableRowElement, index: number): string {
    const text = row.cells[index]?.textContent;
    if (text == null) throw new Error("SmartCare returned a grid row with missing columns.");
    return text.trim();
  }

  function pageResponse(page: Document) {
    const field = page.querySelector<HTMLInputElement>('input[id$="_HiddenFieldPageResponse"]');
    const data = field?.value.match(/^##STARTPAGERESPONSEVALUE##([\s\S]+)##ENDPAGERESPONSEVALUE##$/);
    if (!data) throw new Error("SmartCare did not return the page metadata.");
    return JSON.parse(data[1]);
  }

  function listDocuments(page: Document): SmartCareDocument[] {
    const grid = page.getElementById("GridViewDocumentListRadGrid");
    if (!grid) throw new Error("SmartCare did not return the Documents grid.");
    return [...grid.querySelectorAll<HTMLSpanElement>("span.GridLinks[title]")]
      .filter(link => link.title.trim() === "Diagnosis Document")
      .map(link => {
        const row = link.closest("tr");
        const documentId = link.getAttribute("onclick")?.match(/,\s*978,\s*(\d+),/)?.[1];
        if (!documentId || !row) throw new Error("SmartCare returned an unrecognized Diagnosis Document link.");
        const status = cellText(row, 3);
        const version = cellText(row, 4);
        if (!status || !version) throw new Error("SmartCare did not return the Diagnosis Document status or version.");
        return { documentId, status, version };
      });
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
      if (String(pageResponse(result.page).ClientId) !== id || position !== String(index) || count === undefined ||
          (index > 0 && Number(count) !== pageCount)) {
        throw new Error("SmartCare did not confirm the chart and Documents pagination.");
      }
      pageCount = Number(count);
      for (const entry of listDocuments(result.page)) {
        if (documents.has(entry.documentId)) throw new Error("The Documents list changed during pagination.");
        documents.set(entry.documentId, entry);
      }
    }
    return [...documents.values()];
  }

  try {
    const list = await readScreen("List.aspx", { isPopUp: "null", scId: "5", isExternalURL: "false" }, {
      UCName: "",
      VerboseData: "",
      requestParametersValues: `DocumentNavigationName=Documents^${chart}`,
    });
    const documents = allDates ? await listAllDates() : listDocuments(list.page);
    if (!targetDocument) return { status: "listed", clientId: id, documents };

    const entry = documents.find(item => item.documentId === targetDocument);
    if (!entry) return { status: "not_in_list_response", clientId: id, documentId: targetDocument, documents };
    if (entry.status !== "In Progress") return { status: "not_in_progress", clientId: id, document: entry };

    const editor = await readScreen("Documents.aspx", { scId: "978", isExternalURL: "false" }, {
      DFATabIndex: "undefined",
      requestParametersValues: `DocumentId=${targetDocument}^MoreDetail=N^${chart}`,
    });
    const editorClient = editor.page.querySelector<HTMLInputElement>('input[id$="_Hidden_ClientId"]')?.value;
    const editorId = editor.html.match(/\\u003cDocumentId\\u003e(\d+)\\u003c\/DocumentId\\u003e/)?.[1];
    if (editorClient !== id || editorId !== targetDocument) {
      throw new Error("The editor response did not identify the requested client and document.");
    }
    const information = pageResponse(editor.page).ObjectDocumentInformation;
    if (String(information?.DocumentId) !== targetDocument || information?.CurrentVersionStatusName !== "In Progress") {
      throw new Error("The editor response did not confirm the document is In Progress.");
    }
    const rows = [...editor.page.querySelectorAll<HTMLTableRowElement>(
      'tr[id*="_DiagnosisDocumentTabPage_"][id*="_GridViewInsert_DXDataRow"]',
    )]
      .map(row => ({
        icd10: cellText(row, 4),
        type: cellText(row, 9),
        severity: cellText(row, 10),
      }));
    const readback = { clientId: id, document: entry, diagnoses: rows };
    if (!diagnoses) return { status: "read", ...readback };

    const match = rows.length === diagnoses.length && rows.every((actual, index) => {
      const expected = diagnoses[index];
      return actual.icd10 === expected.icd10.trim().toUpperCase() && actual.type === expected.type &&
        actual.severity === (expected.severity ?? "");
    });
    return { status: match ? "verified" : "mismatch", ...readback };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof ReadbackContextError) return { status: error.status, reason };
    return { status: "readback_failed", clientId: id, documentId: targetDocument, reason };
  }
};
