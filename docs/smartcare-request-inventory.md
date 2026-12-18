# SmartCare request inventory

Deployment approval lives in [`scripts/smartcare-readback.ts`](../scripts/smartcare-readback.ts) and requires integration-owner review. The shipped policy is empty. Standalone preflight can return `catalog_resolved` with the selected exact mapping once the deployment and operator have catalog approval. Readback, filing, and recovery are disabled in the shipped build.

## Scope evidence required for enrollment

- Record the exact HTTPS origin, canonical application base, training clinic, approved account and effective role, explicit authorized client chart IDs, and approval expiry. Keep evidence references in the corresponding account and operation policy entries.
- Independently establish that the exact application serves the restricted training clinic. Establish that the effective browser session is bound to the approved account and its fixed least-privileged role, that the authorized charts belong to the clinic, and that the server enforces the reviewed operation under that scope. The evidence must cover the binding from the signed-in page's account indicator to the principal used for HTTP requests, including when the indicator could be stale. If a shared browser session could authorize the call under a different principal, leave the operation disabled.
- The browser timestamp, account indicator, and active chart context detect changes around each request. The input client ID selects the requested chart. Scope approval comes from the reviewed deployment policy and the guarantees documented in its evidence.
- Keep request and response rules in the shared boundary when adding an operation. Each operation needs its own review of the destination, permitted fields, effect, and server-enforced scope at the point of use. The existing Documents, Unsaved Changes, staging, unsigned save, and restoration contracts are exercised in the simulator while evidence and response rules for those operations are developed.

## Catalog

| Operation | Destination | Method | Action | Permitted fields | Effect | Required evidence |
| --- | --- | --- | --- | --- | --- | --- |
| `catalog_lookup` | `<approved HTTPS origin><application base>/ICD10Diagnosis/GenericHandlers/ICDTenDiagnosisDocumentHandler.ashx` with no query | POST | `TypeSearchICDKeyword` | One form field `requestParametersValues` containing, in order, `CustomAction=TypeSearchICDKeyword`, `DXSearchPreference1=0`, `DXSearchPreference2=0`, `DXSearchPreference3=0`, `SearchType=ICDCode`, and `SearchKeyWord=<one normalized ICD-10 code>`, joined by `^` | Read an exact ICD-10 mapping from the scoped catalog. The request contains no chart ID or diagnosis rows. | The enrollment evidence above plus independent confirmation that this authenticated action only reads the approved catalog and that it returns catalog mappings under the restricted deployment's scope. No live approval is recorded. |

The request boundary uses browser-managed same-origin credentials and manual redirects. It checks the expected response URL and HTTP status before consuming data. Session and scope failures carry a fixed reason, the operation, the workflow phase, and an opaque run reference when available. Timing uses static operation labels and elapsed times.
