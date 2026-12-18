# SmartCare diagnosis filing presentation notes

## Opening

> The input is a SmartCare client ID and an ordered list of diagnoses. The result is one validated, unsigned Diagnosis Document in the right chart. I report success after reading back what SmartCare actually saved. The clinician still owns review and signing.

SmartCare's browser app uses private HTTP requests for catalog search, staging, autosave, validation, and readback. The runner uses those requests in the original signed-in tab. The tab supplies the browser-managed session and active chart context. The assignment describes a workflow where the integration and clinician share that session. [Assignment brief](instructions.md)

The live assignment demo runs the earlier filing runner in the training sandbox. The standalone browser build includes the Appleseed assignment scope. Other deployments require reviewed scope and operation evidence for a shared session. [Request inventory](smartcare-request-inventory.md)

## Slide outline for the live batch demo

### 1. From one JSON file to the right charts

Show a two-client batch and open the first matching chart. The operator reviews the chart and any Flag Alert or Unsaved Changes before each filing. The runner processes one client at a time and verifies the saved unsigned draft in SmartCare. [Batch JSON and launcher steps](../README.md#file-a-list-of-clients)

### 2. Active queue and filing history in the same batch

Use the live screenshot below. Point out client `14840` in the active queue with the yellow `F99.99` catalog error, then client `14824` in **Batch filing history** as **Already filed**. Both rows belong to `live-auto-archive-retest.json`. Verified results move automatically. Failed requests stay available for correction. **Show archived requests** on the matching chart reveals the original input, amendments, and individual attempts.

![Live SmartCare shows client 14840 failed in the active batch and client 14824 already filed in Batch filing history](images/smartcare/live-batch-active-and-history.png)

### 3. Correct the input and show the actual draft

The assignment's original D input included `F99.99`. SmartCare returned no exact catalog match, and the initial run left D's Documents list empty. In a separate live correction, removing that one code and uploading the amended JSON created unsigned document `346642`. Caption the screenshot **After correcting D's input**. The screenshot records the correction before automatic archiving was added. [Live correction findings](smartcare-exploration.md#live-batch-retry-and-corrected-input)

![Live SmartCare shows corrected client 14840 filing as document 346642 In Progress, using the first amendment](images/smartcare/live-batch-corrected-filing.png)

### 4. Report outcomes and show the independent check

Use the A–D results below. For the three-row filings, compare the client ID, document ID, **In Progress** status, and ordered rows from the saved editor against the expected input. Verify that the all-date Diagnosis Document list contains one unsigned draft per chart. Show that A's identical rerun kept the same document ID and that D's original invalid input stopped before a draft was opened. [A–D evidence](#evidence-to-mention-if-asked)

Show the batch result returned by `await window.getSmartCareBatchResults()` or **Download results JSON**. Before correcting D, its status was `catalog_no_match` with `nextAction: "correct_input"`. After correction, the current status was `filed`, with document `346642`, while `lastFailure` and `attempts` preserved the original error. Keep the live evidence separate from the local regression matrix, which exercised all 12 supported type and severity combinations across the simulated batch. [Batch results API](../README.md#read-batch-results-from-the-launcher) · [Simulation test](../tests/smartcare-filing-queue.test.cjs)

## Live SmartCare sandbox demo

The queue recording begins with a live Chrome capture from scratch chart `14815`. The queue shows **Already filed** for `346641` and **In Progress** as its last observed state. The read-only check matched both ordered rows, version `1`, the Diagnosis Documents list, and the Unsaved Changes list before and after. [Play the filing queue recording](images/smartcare/filing-queue-demo.mp4)

The earlier live recording shows the reset on that chart. It removes the previous demo draft `346640`, files new draft `346641` as **In Progress**, and reruns the same input to show **Already filed** with the same ID. [Play the 44-second live filing](images/smartcare/live-filing-demo.mp4)

![SmartCare displays the two rows on unsigned draft 346641 while the filing panel confirms the same ID on rerun](images/smartcare/live-filing-verified.png)

To present the live readback, run `npm run demo` with the dedicated launcher profile and open scratch chart `14815`. Select **Use sample JSON**, confirm chart review, and submit the existing draft’s input. Point out the separate filing result, document ID, and document state. [Live launcher steps](../README.md#run-the-live-sandbox-demo)

The first live checked refile reached autosave on draft `346641` and stopped at **Recovery required**. SmartCare opened pending item `261` when the runner requested the saved editor to check its revision before committing the amendment. An explicit pending read confirmed that item `261` belongs to this filing and contains the proposed **Medium** severity. The runner stopped before issuing the save. [Play the live refile attempt](images/smartcare/live-refile-recovery.mp4)

The updated live launcher successfully refiles without creating an autosave item. The recording shows the ordered rows changing on `346641` and a second checked refile restoring the original rows. SmartCare verified the same **In Progress** draft after each save. The Unsaved Changes prompt refers to earlier scratch work, which remained in place. [Play the successful live refile](images/smartcare/live-checked-refile.mp4)

## Filing queue in the correction simulator

Use the simulated chapter of the queue recording to show filing, same-ID **Retry**, and a checked correction on document `91001`. The simulator then changes the saved rows at the same version. A second amendment reports **Conflict with filed JSON** and the clinician’s rows remain visible in **Review simulated Documents**. Open **Filing history** to compare the original, verified correction, and blocked amendment. The recording shows **Clear** moving a request to history. The current launcher uses **Archive request** for that action and moves verified results automatically. [Play the queue recording](images/smartcare/filing-queue-demo.mp4) · [Run the correction simulator](../README.md#run-the-local-simulation)

The standalone bookmark workflow also has a [live training recording](images/smartcare/live-smartcare.mp4).

## Filing panel and TypeScript API

| Entry point | How it starts | Where the result goes |
| --- | --- | --- |
| Panel | The launcher opens the panel in a signed-in training chart. The person chooses the sample JSON, confirms the chart review, and clicks **File unsigned draft**. | The panel shows progress, then the verified document ID and timings. |
| TypeScript API | A browser integration that already has the diagnosis object calls `fileDiagnosisDraft(input)` in the signed-in SmartCare tab. | The caller receives a structured result with the status and any verified ID or review information. It can subscribe to progress and timings through `onTiming`. |
| Launcher batch report | The operator imports a list and reviews each matching chart before submitting. The caller uses `getSmartCareBatchResults()` in the launcher tab. | Each case has a current status, next action, and attempt history. The same report can be downloaded from either batch view. |

The panel reads the JSON file locally and sends the filing requests from the signed-in training tab. The current API starts with the parsed object and uses the reviewed integration policy. The API caller is responsible for the chart and Flag Alert review that the panel asks the operator to confirm. [Run the live demo](../README.md#run-the-live-sandbox-demo) · [Call the API](../README.md#call-filing-from-typescript)

The panel opens a progress dialog that blocks interaction in that tab during filing. It resets chart confirmation when it detects a changed chart context. The API has no progress dialog. A browser lock prevents overlapping script runs for the same chart within one browser profile. A clinician in a separate session can still change the chart. [Panel and browser lock](../ARCHITECTURE.md#smartcare-scripts)

## Walk through one filing

Use the three-row assignment example. The order is `F33.1` Primary with Medium severity, `F41.1` Additional, then `Z59.00` Provisional. The last two rows have blank severity. [Example JSON](../README.md#diagnosis-json)

1. **Check input and scope.** Require a numeric client ID as a string and at least one diagnosis. Normalize the codes and validate the type and optional severity. Match the requested client to the approved open chart. Confirm the deployment, operator, session, and permissions for the operations the run needs.
2. **Resolve each code before staging.** Look up each distinct ICD-10 code once. Use an exact result with the intended SmartCare code and SNOMED mapping. For the three assignment codes, verify that the catalog still contains the mapping tested on the scratch draft. Stop for absent, ambiguous, or malformed results.
3. **Check the chart and pending work.** Read all pages of the all-date Documents list, since the default window can hide an old draft. Verify the client and pagination as each page arrives. Under the browser lock, read current state again and check Unsaved Changes. A unique exact In Progress draft can satisfy the request after unsigned validation and fresh readback. A competing draft, different ordered rows, or pending work with unclear ownership triggers a stop or review.
4. **Stage the new draft.** Record the original Documents list and a fingerprint of the ordered input in a browser checkpoint. Check the client and author in the new-draft response. Remove inherited rows only when SmartCare identifies them as temporary rows on that new draft. Stage the requested rows in order without pushing them into the chart's clinical problem list.
5. **Autosave and save.** Record a filing reference before autosave. Confirm that Unsaved Changes identifies the new pending item for this client. When the pending list returns the filing reference, reopen the pending editor and compare its ordered rows. Save using the confirmed pending item and capture the returned document ID and unsigned validation evidence. The historical update request uses `ActionSignOrComplete=true` for validation and leaves actual signing to the clinician's separate action.
6. **Read back from SmartCare.** Confirm the document in the all-date list, open the stored editor, and compare the client, document ID, In Progress status, and exact ordered rows, including ICD-10, type, and severity. Confirm the status and version with another list read. The runner checks for unresolved pending work between two verifications of the saved draft and checks the stored revision when available. Report `filed` only after verification passes. An identical retry verifies the same document and returns `already_filed` without writing.

SmartCare can return HTTP 200 with a session-expiry message. In one delete trial, it returned 200 while the draft still appeared in Documents. The result comes from the stored state and the unsigned validation evidence. [Training findings](smartcare-exploration.md#smartcare-behavior)

## How the request boundary limits access

- Require reviewed evidence for the exact HTTPS origin, application path, training clinic, approved operator and effective role, authorized chart IDs, and approval expiry. Browser context detects changes during a run. The policy and server-side evidence establish authorization.
- Check the operation, destination, and permitted form fields before dispatch. Use browser-managed same-origin credentials and prevent automatic redirect following. Catalog lookup sends one normalized code and fixed search parameters. It carries no client ID or diagnosis rows.
- Recheck the session, operator, and chart around HTTP calls. Reject unexpected response destinations, sign-in pages, active-session warnings, and SmartCare's session-expiry metadata. Scope denials use fixed messages and an opaque run reference where available. The timing output records operation names and elapsed time.
- Parse returned Documents HTML as inert data. The listing has a 100-page cap and rejects invalid page counts and repeated document IDs. The editor must identify the same chart and document as the verified listing. A fresh listing confirms its status and version.
- Require proof from SmartCare that each chart read or write stays within the approved scope at the point it runs. An account-wide Unsaved Changes response is a release blocker until there is a chart-scoped read. A client-side context check cannot prevent a server action from using stale page history. Verified enrollment and those operation-specific guarantees are prerequisites for live filing. [Request inventory](smartcare-request-inventory.md)

## What happens when a write is interrupted

The checkpoint records the filing phase, input, starting Documents list, and any attributable pending or saved IDs. The runner saves that evidence before state-changing steps. A retry first reconciles it with fresh SmartCare reads. Blindly repeating an `update` risks writing against SmartCare's server-side page history after a pending ID has already been consumed. [Interruption results](smartcare-exploration.md#interrupted-filing)

| Situation | Decision and evidence |
| --- | --- |
| Autosave response is lost | Recover the item only when SmartCare returns the matching filing reference, its pending editor returns the original ordered rows, and the saved baseline still matches. If ownership or contents are unclear, preserve the item for clinician review. |
| Final-save response is lost | Look for a unique exact In Progress result. Accept it only after unsigned validation and fresh checks of the revision, rows, Documents list, and pending state. This can satisfy the request without granting ownership for a later edit. If evidence is insufficient, return `recovery_required` and preserve the work. |
| Corrected input arrives after a verified filing | Change the same document only after confirming filing ownership, expected revision, original rows, and pending state. If SmartCare saves a rejected correction, restore the original rows when the recorded revision and stored rows still identify that correction. Independently verify the restoration. |
| A new draft fails validation | Restore the starting state only if the pending item or draft can be attributed to the filing. Recheck Documents and Unsaved Changes before reporting `filing_failed` with restoration confirmed. If another edit appears or verification is incomplete, retain the checkpoint and report `recovery_required`. |

In the training trial, two sessions saved different severities under the same document version. That is why version alone cannot establish ownership or protect a correction. Compare the exact ordered rows and revision, and stop when SmartCare shows unrelated changes. [Same-version edit trial](smartcare-exploration.md#working-alongside-a-clinician) · [Ownership decision](adr/0001-require-ownership-to-edit-an-existing-draft.md) · [Restoration decision](adr/0002-prove-restoration-before-post-save-validation.md)

## What the benchmarks changed

| Finding | Decision |
| --- | --- |
| With immediate simulated responses, the API and direct JSON-file runner both had an 18.1 ms median over 48 paired runs. They sent the same 26 requests in the same order. In a separate simulator run, panel submit-to-result took about 23 ms. | Keep both entry points for their callers. Their filing time is close. The panel's measurement starts at submit and excludes the operator's time choosing the file and reviewing the chart. |
| The live scratch retry fell from 17 to 11 requests and from 3.74 s to 2.29 s median across four runs per build. In the guarded one-page fixture, fresh filing fell from 27 to 25 requests and the identical retry from 11 to 9. | Reuse an all-date list verified in the same run. Keep both saved editor reads and the fresh Documents list after the final editor read. |
| Three live catalog calls took about 0.18–0.19 s sequentially and 1.09 s concurrently in one session. Chrome dispatched the concurrent calls together. The first response bytes arrived with roughly 500 ms steps. Simultaneous calls across two separately signed-in sessions both responded in about 60 ms. | Keep the distinct-code lookups sequential. Classic ASP.NET session locking with half-second lock polling fits the evidence. SmartCare's exact server configuration is unverified. The staging, autosave, and save calls also depend on the results of the previous step. |

The live retry benchmark used the already-filed scratch draft. The fresh-filing request comparison used the simulator. [Performance measurements](smartcare-exploration.md#performance-after-reusing-the-documents-list) · [Request-count test](../tests/smartcare-filing.test.cjs) · [Microsoft's ASP.NET session lock documentation](https://learn.microsoft.com/en-us/previous-versions/aspnet/ms178587%28v%3Dvs.100%29)

## Evidence to mention if asked

| Training case | Observed outcome |
| --- | --- |
| A `14824` | Filed and verified unsigned draft `346639`. Repeating the same input verified the same ID without creating another draft. |
| B `14838` | Filed and verified unsigned draft `346620` with the requested rows. The chart's existing diagnosis was preserved. |
| C `14873` | The operator reviewed the Flag Alert. The runner verified unsigned draft `346621`, and existing document `611` remained **Signed**. |
| D `14840` | The original input stopped before creating a draft because `F99.99` had no exact catalog match. The corrected input later filed unsigned draft `346642` with the three valid rows. |

A fresh read-only check of all four training charts matched the client and document IDs above. Each chart listed exactly one Diagnosis Document in **In Progress**, version `1`. Each saved editor returned `F33.1` Primary with Medium severity, `F41.1` Additional with blank severity, then `Z59.00` Provisional with blank severity, in that order. Client C's existing document `611` still listed **Signed**. Signing stays with the clinician. [Assignment requirements](instructions.md#requirements) · [Training findings](smartcare-exploration.md#live-batch-retry-and-corrected-input)

Other training trials reproduced lost autosave and save responses, same-version overwrites, and restoration on the same draft after a rejected correction. Local regression tests simulate the full filing flow, malformed responses, interrupted runs, and the shipped policy's zero-request denials. [Assignment and recovery evidence](smartcare-exploration.md) · [Request-scope tests](../tests/smartcare-scope.test.cjs)

## What to discuss with Jordan

- **Shared sessions.** I recall Jordan describing the shared clinician session as the current setup. The assignment confirms that setup. I don't recall Jordan's reason. Ask which part of the clinician workflow depends on sharing a session and when the clinician is expected to resume editing.
- **Headless browser.** A headless browser could host an authenticated runner that still files over HTTP. Consider it after clarifying who owns sign-in and chart review, whether a separate session is acceptable, and how the runner would establish the same scope. A second tab in the original browser profile showed an active-session warning in training.
- **Broader input blocking.** The panel already blocks clicks and typing in its own tab during filing. An exclusive editing window would be a separate workflow change to discuss with clinicians. A SmartCare lock or conditional update could protect saves from conflicting edits in another session. Keep the shared-session behavior for now and ask Jordan how clinicians coordinate concurrent edits today. [Shared-session findings](smartcare-exploration.md#working-alongside-a-clinician)
