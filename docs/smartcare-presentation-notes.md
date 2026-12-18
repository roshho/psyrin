# SmartCare diagnosis filing presentation notes

## Opening

> The input is a SmartCare client ID and an ordered list of diagnoses. The result is one validated, unsigned Diagnosis Document in the right chart. I report success after reading back what SmartCare actually saved. The clinician still owns review and signing.

SmartCare's browser app uses private HTTP requests for catalog search, staging, autosave, validation, and readback. The runner uses those requests in the original signed-in tab. The tab supplies the browser-managed session and active chart context. The assignment describes a workflow where the integration and clinician share that session. [Assignment brief](instructions.md)

The branch runs live in the Appleseed training portal. Its assignment profile checks the exact application URL, organization banner, operator and assigned charts. The general enrollment policy for other deployments is empty. [Request inventory](smartcare-request-inventory.md)

## Live SmartCare sandbox demo

[Play the 2-minute, 21-second live recording](images/smartcare/live-smartcare.mp4)

| Time | What the recording shows |
| --- | --- |
| 0:00 | Upload client B's JSON while chart A is open. The runner reports a chart mismatch with zero HTTP requests. |
| 0:12 | Rerun client A `14824` and verify draft `346639`. SmartCare's Documents list shows one In Progress draft. Reopen it in the native editor to review the three rows. |
| 0:38 | Verify client B `14838` and existing draft `346620`. The native Client Summary still shows `F43.23`. |
| 0:55 | Review client C's native Flag Alert and verify unsigned draft `346621`. The earlier signed draft `611` was preserved in the live checks. |
| 1:26 | Submit client D `14840` and observe the live catalog's missing `F99.99` match. The runner stops before writing. |
| 1:41 | Drop one successful Documents response in the browser. The runner stops during preflight, then verifies the same draft on retry. |
| 1:58 | Submit on scratch chart `14815`. The runner reports four existing In Progress drafts and stops before writing. The native Documents list shows all four. |

This recording captures the assignment runner's live reruns and native readback. The first save of A's draft happened during an earlier live run. The browser-side interruption covers a read only. [Live filing and interruption findings](smartcare-exploration.md)

To present live, open the generated bookmark launcher. Sign in, open client A, and review the chart, Flag Alert, and Unsaved Changes. Open the panel with the bookmark, choose the assignment JSON, and click **File unsigned draft**. An identical rerun verifies the existing draft. [Launcher and filing steps](../README.md#file-in-the-live-training-sandbox)

## Filing panel and TypeScript API

| Entry point | How it starts | Where the result goes |
| --- | --- | --- |
| Panel | The bookmark launcher opens the panel in a signed-in training chart. The person chooses the JSON file, confirms the chart review, and clicks **File unsigned draft**. | The panel shows progress, then the verified document ID and timings. |
| TypeScript API | A browser integration that already has the diagnosis object calls `fileDiagnosisDraft(input, { reviewedAssignmentPending: true })` in the signed-in training tab after the operator's review. | The caller receives a structured result with the status and any verified ID or review information. It can subscribe to progress and timings through `onTiming`. |

The panel reads the JSON file locally and sends the filing requests from the signed-in training tab. The API starts with the parsed object. The API caller is responsible for the chart, Flag Alert, and Unsaved Changes review that the panel asks the operator to confirm. [Run the live demo](../README.md#file-in-the-live-training-sandbox) · [Call the API](../README.md#call-filing-from-typescript)

The panel opens a progress dialog that blocks interaction in that tab during filing. It resets chart confirmation when it detects a changed chart context. The API has no progress dialog. A browser lock prevents overlapping script runs for the same chart within one browser profile. A clinician in a separate session can still change the chart. [Panel and browser lock](../ARCHITECTURE.md#smartcare-scripts)

## Walk through one filing

Use the three-row assignment example. The order is `F33.1` Primary with Medium severity, `F41.1` Additional, then `Z59.00` Provisional. The last two rows have blank severity. [Example JSON](../README.md#diagnosis-json)

1. **Check input and scope.** Require a numeric client ID as a string and at least one diagnosis. Normalize the codes and validate the type and optional severity. Match the requested client to the approved open chart. Confirm the deployment, operator, session, and permissions for the operations the run needs.
2. **Resolve each code before staging.** Look up each distinct ICD-10 code once. Use an exact result with the intended SmartCare code and SNOMED mapping. For the three assignment codes, verify that the catalog still contains the mapping tested on the scratch draft. Stop for absent, ambiguous, or malformed results.
3. **Check the chart and pending work.** Read all pages of the all-date Documents list, since the default window can hide an old draft. Verify the client and pagination as each page arrives. Under the browser lock, read current state again. In training, the operator reviews pending work in the native Unsaved Changes menu. A unique exact In Progress draft can satisfy the request after unsigned validation and fresh readback. A competing draft, different ordered rows, or pending work with unclear ownership triggers a stop or review.
4. **Stage the new draft.** Record the original Documents list and a fingerprint of the ordered input in a browser checkpoint. Check the client and author in the new-draft response. Remove inherited rows only when SmartCare identifies them as temporary rows on that new draft. Stage the requested rows in order without pushing them into the chart's clinical problem list.
5. **Autosave and save.** Record a filing reference before autosave. In training, reopen the exact pending item identified in the autosave response and compare its ordered rows. Save using that item and capture the returned document ID and unsigned validation evidence. Signing remains a separate clinician action.
6. **Read back from SmartCare.** Confirm the document in the all-date list, open the stored editor, and compare the client, document ID, In Progress status, and exact ordered rows, including ICD-10, type, and severity. Confirm the status and version with another list read. The runner checks for unresolved pending work between two verifications of the saved draft and checks the stored revision when available. Report `filed` only after verification passes. An identical retry verifies the same document and returns `already_filed` without writing.

SmartCare can return HTTP 200 with a session-expiry message. In one delete trial, it returned 200 while the draft still appeared in Documents. The result comes from the stored state and the unsigned validation evidence. [Training findings](smartcare-exploration.md#smartcare-behavior)

## How the request boundary limits access

- The assignment profile permits the exact HTTPS origin, application path, training banner, operator, and handout chart IDs. Browser context detects changes during a run.
- Check the operation, destination, and permitted form fields before dispatch. Use browser-managed same-origin credentials and prevent automatic redirect following. Catalog lookup sends one normalized code and fixed search parameters. It carries no client ID or diagnosis rows.
- Recheck the session, operator, and chart around HTTP calls. Reject unexpected response destinations, sign-in pages, active-session warnings, and SmartCare's session-expiry metadata. Scope denials use fixed messages and an opaque run reference where available. The timing output records operation names and elapsed time.
- Parse returned Documents HTML as inert data. The listing has a 100-page cap and rejects invalid page counts and repeated document IDs. The editor must identify the same chart and document as the verified listing. A fresh listing confirms its status and version.
- The assignment runner leaves account-wide Unsaved Changes reads and pending-delete requests disabled. SmartCare controls server-side authorization. The generic policy requires separate enrollment and operation-specific server evidence before use beyond this assignment. [Request inventory](smartcare-request-inventory.md) · [Training profile decision](adr/0004-enable-the-appleseed-assignment-sandbox.md)

## What happens when a write is interrupted

The checkpoint records the filing phase, input fingerprint, starting Documents state, and any attributable pending or saved IDs. The runner saves that evidence before state-changing steps. A retry first reconciles it with fresh SmartCare reads. The table includes both training behavior and recovery contracts exercised in earlier trials or simulation. [Interruption results](smartcare-exploration.md#interrupted-filing)

| Situation | Decision and evidence |
| --- | --- |
| Autosave response is lost | Recover the item only when SmartCare returns the matching filing reference, its pending editor returns the original ordered rows, and the saved baseline still matches. If ownership or contents are unclear, preserve the item for clinician review. |
| Final-save response is lost | Look for a unique exact In Progress result. Accept it only after unsigned validation and fresh checks of the revision, rows, Documents list, and pending state. This can satisfy the request without granting ownership for a later edit. If evidence is insufficient, return `recovery_required` and preserve the work. |
| Corrected input arrives after a verified filing | The assignment runner stops for review. Make the in-place correction in SmartCare. Earlier scratch trials and the generic recovery contract document the ownership and revision evidence that an automated correction would require. |
| A new draft fails validation | Restore the starting state only if the pending item or draft can be attributed to the filing. Recheck Documents and Unsaved Changes before reporting `filing_failed` with restoration confirmed. If another edit appears or verification is incomplete, retain the checkpoint and report `recovery_required`. |

In the training trial, two sessions saved different severities under the same document version. That is why version alone cannot establish ownership or protect a correction. Compare the exact ordered rows and revision, and stop when SmartCare shows unrelated changes. [Same-version edit trial](smartcare-exploration.md#working-alongside-a-clinician) · [Ownership decision](adr/0001-require-ownership-to-edit-an-existing-draft.md) · [Restoration decision](adr/0002-prove-restoration-before-post-save-validation.md)

## What the benchmarks changed

| Finding | Decision |
| --- | --- |
| With immediate simulated responses, the API and direct JSON-file runner both had an 18.1 ms median over 48 paired runs. They sent the same 26 requests in the same order. In a separate simulator run, panel submit-to-result took about 23 ms. | Keep both entry points for their callers. Their filing time is close. The panel's measurement starts at submit and excludes the operator's time choosing the file and reviewing the chart. |
| The live scratch retry fell from 17 to 11 requests and from 3.74 s to 2.29 s median across four runs per build. In the guarded one-page fixture, fresh filing fell from 27 to 23 requests and the identical retry from 11 to 9. | Reuse an all-date list verified in the same run. Keep both saved editor reads and the fresh Documents list after the final editor read. |
| Three live catalog calls took about 0.18–0.19 s sequentially and 1.09 s concurrently in one session. Chrome dispatched the concurrent calls together. The first response bytes arrived with roughly 500 ms steps. Simultaneous calls across two separately signed-in sessions both responded in about 60 ms. | Keep the distinct-code lookups sequential. Classic ASP.NET session locking with half-second lock polling fits the evidence. SmartCare's exact server configuration is unverified. The staging, autosave, and save calls also depend on the results of the previous step. |

The live retry benchmark used the already-filed scratch draft. The fresh-filing request comparison used the simulator. [Request-count test](../tests/smartcare-filing.test.cjs) · [Microsoft's ASP.NET session lock documentation](https://learn.microsoft.com/en-us/previous-versions/aspnet/ms178587%28v%3Dvs.100%29)

## Evidence to mention if asked

| Training case | Observed outcome |
| --- | --- |
| A | Filed and verified one unsigned draft. Repeating the same input returned the same ID. |
| B | The chart already had a diagnosis and a long Documents history. The runner removed the temporary copy from the new draft, filed the requested rows, and preserved the chart diagnosis. |
| C | The operator reviewed the Flag Alert. The runner filed a separate unsigned draft and preserved the existing signed document. |
| D | The catalog returned no exact mapping for `F99.99`. The run stopped before opening a draft. |

Other training trials reproduced lost autosave and save responses, same-version overwrites, and restoration on the same draft after a rejected correction. Local regression tests simulate the full filing flow, malformed responses, interrupted runs, and the shipped policy's zero-request denials. [Assignment and recovery evidence](smartcare-exploration.md) · [Request-scope tests](../tests/smartcare-scope.test.cjs)

## What to discuss with Jordan

- **Shared sessions.** I recall Jordan describing the shared clinician session as the current setup. The assignment confirms that setup. I don't recall Jordan's reason. Ask which part of the clinician workflow depends on sharing a session and when the clinician is expected to resume editing.
- **Headless browser.** A headless browser could host an authenticated runner that still files over HTTP. Consider it after clarifying who owns sign-in and chart review, whether a separate session is acceptable, and how the runner would establish the same scope. A second tab in the original browser profile showed an active-session warning in training.
- **Broader input blocking.** The panel already blocks clicks and typing in its own tab during filing. An exclusive editing window would be a separate workflow change to discuss with clinicians. A SmartCare lock or conditional update could protect saves from conflicting edits in another session. Keep the shared-session behavior for now and ask Jordan how clinicians coordinate concurrent edits today. [Shared-session findings](smartcare-exploration.md#working-alongside-a-clinician)
