# SmartCare request inventory

Deployment approval lives in [`scripts/smartcare-readback.ts`](../scripts/smartcare-readback.ts) and requires integration-owner review. The shipped policy is empty. An enrolled operator can use exact catalog lookup and scoped Documents readback after each operation is approved. Standalone preflight can use both capabilities. Filing and recovery require additional operations that are disabled in the shipped code.

## Scope evidence required for enrollment

- Record the exact HTTPS origin, canonical application base, training clinic, approved account and effective role, explicit authorized client chart IDs, and approval expiry. Keep evidence references in the corresponding account and operation policy entries.
- Independently establish that the exact application serves the restricted training clinic. Establish that the effective browser session is bound to the approved account and its fixed least-privileged role, that the authorized charts belong to the clinic, and that the server enforces the reviewed operation under that scope. The evidence must cover the binding from the signed-in page's account indicator to the principal used for HTTP requests, including when the indicator could be stale. If a shared browser session could authorize the call under a different principal, leave the operation disabled.
- The browser timestamp, account indicator, and active chart context detect changes around each request. The input client ID selects the requested chart. Scope approval comes from the reviewed deployment policy and the guarantees documented in its evidence.
- Keep request and response rules in the shared boundary when adding an operation. Each operation needs its own review of the destination, permitted fields, effect, and server-enforced scope at the point of use. Unsaved Changes, staging, unsigned save, and restoration continue to use simulator-only approvals.

## Catalog

| Operation | Destination | Method | Action | Permitted fields | Effect | Required evidence |
| --- | --- | --- | --- | --- | --- | --- |
| `catalog_lookup` | `<approved HTTPS origin><application base>/ICD10Diagnosis/GenericHandlers/ICDTenDiagnosisDocumentHandler.ashx` with no query | POST | `TypeSearchICDKeyword` | One form field `requestParametersValues` containing, in order, `CustomAction=TypeSearchICDKeyword`, `DXSearchPreference1=0`, `DXSearchPreference2=0`, `DXSearchPreference3=0`, `SearchType=ICDCode`, and `SearchKeyWord=<one normalized ICD-10 code>`, joined by `^` | Read an exact ICD-10 mapping from the scoped catalog. The request contains no chart ID or diagnosis rows. | The enrollment evidence above plus independent confirmation that this authenticated action only reads the approved catalog and that it returns catalog mappings under the restricted deployment's scope. No live approval is recorded. |

## Documents

Each operation uses `POST` and sends the form fields in its row plus `ajaxRequest=true`, `historyId`, `hiddenFieldApplicationHistoryXML`, and `CurrentBannerTabIndex`. Those browser context values come from the authorized run and are checked around each request. Paths are relative to the approved HTTPS origin and application base.

| Operation | Destination | Form action | Other permitted form fields | Effect and required server guarantee |
| --- | --- | --- | --- | --- |
| `documents_list` | `/BasePages/List.aspx?isPopUp=null&scId=5&isExternalURL=false` | `action=` | `TabIndex=0`, `containerChanged=true`, `UCName=`, `VerboseData=`, `requestParametersValues=DocumentNavigationName=Documents^clientId=<authorized chart>^clientName=<active chart name>` | Read the default Documents list and establish the browsing context. The server must restrict the list and that context to the authorized chart in the enrolled clinic. |
| `documents_page` | `/BasePages/List.aspx?isPopUp=False&scId=5&isExternalURL=false` | `action=FilterListPageData` | `TabIndex=`, `containerChanged=undefined`, `UCName=/ActivityPages/Client/ListPages/DocumentList.ascx`, `VerboseData=undefined`, `requestParametersValues=filterValues=<fixed filters below>` | Read one all-date page. The server must bind the list history and screen to the authorized chart at the point of access because the filter body carries no separate chart selector. |
| `document_editor` | `/BasePages/Documents.aspx?scId=978&isExternalURL=false` | `action=` | `TabIndex=0`, `containerChanged=true`, `DFATabIndex=undefined`, `requestParametersValues=DocumentId=<verified listing ID>^MoreDetail=N^clientId=<authorized chart>^clientName=<active chart name>` | Read an In Progress Diagnosis Document. The server must enforce clinic and chart membership for the selected document. Opening the editor under this contract must have read-only effects. |

The all-date filters are `ClinicianName=0`, `HiddenFieldAutoSearchStaffId=`, `StaffName=`, `category=`, `DocumentNavigationId=`, `BannerName=`, `Status=1`, `DueDays=10`, `DocumentsCategory=`, `CustomFilter=18`, `DateFilter=112`, `IncludeErroredDocument=N`, `FromDate=`, `ToDate=`, `IncludeExternalDocument=N`, `sortExpression=EffectiveDate desc`, `currentPage=<zero-based index>`, and `ListpageState=E`, joined in that order by `#`. The client allows at most 100 pages per listing and requires the reported index and count to agree with the sequence. It rejects repeated records and page counts inconsistent with the grid.

Each Documents `operationEvidence` entry requires a `serverScope` evidence reference for the exact guarantees above. Set `clinicIdentity` to `metadata` if the reviewed contract supplies an authoritative `ClinicId` in the page metadata. Set it to `server_scope` only if the server guarantee independently establishes the response clinic when that field is absent. The default list can omit its client identifier only under the enrolled operation's chart guarantee. All-date pages require `ClientId` in metadata. The editor requires the hidden client ID, the document ID in metadata and serialized editor data, In Progress status, and a fresh scoped listing that confirms the document's status and version. Contradictory scope fields stop the run. Returned HTML is parsed in an inert template.

No live Documents operation has been approved. The simulator exercises both response clinic evidence and operation-specific server scope evidence.

The request boundary uses browser-managed same-origin credentials and manual redirects. It checks the expected response URL and HTTP status before consuming data. Session and scope failures carry a fixed reason, the operation, the workflow phase, and an opaque run reference when available. Timing uses static operation labels and elapsed times.
