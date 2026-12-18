# SmartCare diagnosis filing

The SmartCare browser runner takes a JSON diagnosis update and files a verified unsigned Diagnosis Document. See the [assignment brief](docs/instructions.md) and the [findings from the training runs](docs/smartcare-exploration.md).

## Run the live sandbox demo

Use a full Git clone with Node.js 24 and Chrome installed. Run these commands from the repository root.

```sh
npm ci
npm run demo
```

1. Sign in to SmartCare in the Chrome window the launcher opens. The panel loads only in that window and its launcher profile. If SmartCare reports recovered unsaved changes, choose **Review Later** to keep the earlier pending work.
2. Click the person icon labelled **Client Search** in the top bar. Enter scratch client `14815` or the assigned training chart ID and open the chart. Review any Flag Alert. The filing panel opens in the bottom-right corner once the chart loads. To reopen the panel after **Close**, reload the page.
3. Click **Use sample JSON** in the panel or select your own diagnosis file to add it to the filing queue. Select the entry, confirm the chart review, and click **File unsigned draft**.
4. After the panel reports **Filed**, open the [Documents list](#find-the-filed-draft-in-smartcare) and check that the draft is **In Progress**. Confirm chart review again and use **Retry** on the selected entry to verify the same draft.
5. To update a verified filing-owned draft, choose **Refile corrected JSON** and review the ordered rows and target document. Confirm chart review and click **Confirm refile**. Review **Documents** and **Unsaved Changes** if the filing reports a conflict or requires recovery.

The first live checked-refile trial stopped before saving when SmartCare returned the pending editor. The updated launcher later verified two checked refiles on the same unsigned draft and preserved the earlier pending work. [Live refile findings and recordings](docs/smartcare-exploration.md#live-checked-refile)

**Filing history** keeps the original JSON, amendments, and every attempt's outcome. Verified filings move to history automatically. Requests that fail or need review stay in the active queue. Use **Show archived requests** on the matching chart to reopen a verified filing for **Retry** or **Refile corrected JSON**. **Archive request** moves an active request to history manually.

The launcher builds the earlier assignment runner from a pinned commit and loads it in the signed-in training tab. In-tab HTTP requests use SmartCare’s browser-managed session and current chart. The demo keeps its own Chrome profile so a retry can recover its filing checkpoint. Set `CHROME_PATH` if Chrome is installed at a custom location. The scratch sample uses `F33.1` Primary with Low severity and `F41.1` Additional. [Live verification](docs/smartcare-exploration.md#live-launcher-verification)

### Find the filed draft in SmartCare

On the chart, select the person icon tab at the top of the left sidebar and click **Documents**. SmartCare opens the **Documents** list and a menu of new document types over it. Click an empty part of the page to close the menu. Set the date filter to **All Dates** and click **Apply Filter**.

The list does not show document IDs. Open each **In Progress** Diagnosis Document and compare its rows with the filed JSON. Close each draft with **✕** and leave it unsigned. A retry that reports **Already filed** keeps the same number of In Progress Diagnosis Documents.

The [assignment brief](docs/instructions.md) authorizes filings in the training tenant. The main integration build follows a separate [reviewed deployment policy](docs/adr/0003-require-reviewed-evidence-for-smartcare-operations.md) for shared sessions. The live launcher is limited to the assignment sandbox.

### Reset the scratch demo for a fresh filing

On scratch client `14815`, open the demo draft with the ID reported by the panel. If SmartCare shows its **Unsaved Changes** prompt, choose **Review Later** to preserve the earlier pending edit. Confirm the demo draft’s ID and **In Progress** status, then choose **Select Action → Delete**. The recorded reset left demo draft `346641`. The original scratch drafts are `346567`, `346580`, and `346634`.

In the same launcher profile, click **Use sample JSON**, confirm the chart, and submit again. The runner checks that the old demo draft is gone and verifies the original Documents and pending-work state before it files a fresh draft. Submit the sample once more to show **Already filed** with the new ID. [Live reset recording](docs/images/smartcare/live-filing-demo.mp4) · [SmartCare’s delete steps](docs/smartcare-manual-workflow.md#5-remove-a-row-or-discard-a-scratch-draft)

## Run the local simulation

`npm run demo:local` opens the local simulation. It keeps the sample chart and drafts in memory and sends zero requests to SmartCare. The [19-second recording](docs/images/smartcare/filing-panel-demo.mp4) shows the simulated workflow.

Run `npm run demo:local -- --simulate-corrections` to exercise the pinned sandbox runner against the same local fixture in Chrome.

1. Click **Use sample JSON**, confirm chart review, and file the unsigned draft. Confirm chart review again and click **Retry** to see **Already filed** for the same document.
2. Click **Use corrected sample JSON**. Review the ordered rows and document ID, confirm chart review, and click **Confirm refile**. Click **Review simulated Documents** to see the corrected rows and the same **In Progress** document.
3. Click **Save simulated clinician edit** to change the saved rows at the same document version. Try the corrected sample again. The panel reports **Conflict with filed JSON**. Click **Review simulated Documents** to confirm the clinician's rows remain saved.
4. Open **Filing history** to compare the original, verified correction, and blocked amendment. To move the blocked request to history manually, click **Archive request** and select **Show archived requests** to reopen it.

The correction simulation has its own Chrome profile and queue. Restarting it resets the simulated chart and browser filing checkpoints, and retains its local queue history.

## Build and test locally

Install Node.js 24 and Chrome, then run these commands from the repository root. `npm ci` installs the versions pinned in [package-lock.json](package-lock.json).

```sh
npm ci
npm test
```

`npm test` builds the browser files and runs the filing and recovery tests against simulated SmartCare responses. The launcher queue tests open headless Chrome and use the same simulated chart. Set `CHROME_PATH` for a custom Chrome installation. To build the browser files without running the tests, run `npm run build`.

## File in the live training sandbox

1. Run `npm ci` and `npm run build`. Open [the generated launcher](dist/open-smartcare-panel.html) in Chromium and drag **SmartCare filing panel** to the bookmarks bar.
2. Sign in to the [Appleseed training portal](https://dtappleseedsc.smartcarenet.com/AppleseedSmartcareTrain) with the assignment account in a dedicated browser profile. Open the intended client chart and review its Flag Alert and Unsaved Changes in SmartCare.
3. Click the bookmark in that tab. Choose your [diagnosis JSON](#diagnosis-json), confirm the chart review, and click **File unsigned draft**.
4. Check the reported document ID in SmartCare's **Documents** list. A successful run independently verifies the exact diagnosis rows and **In Progress** status. Submit the same file again to verify the same ID.

The browser runner reuses the tab's authenticated session and sends direct same-origin SmartCare HTTP requests. The exact training URL, organization banner, assigned operator and chart IDs constrain the live build. The bookmark embeds the local bundle and sends no requests by opening the panel. Preserve your browser profile across retries so the filing checkpoint remains available. [Scope and operation details](docs/smartcare-request-inventory.md)

## Diagnosis JSON

The browser panel, TypeScript API, and simulator use the same input. This is the example for training client A.

```json
{
  "clientId": "14824",
  "diagnoses": [
    { "icd10": "F33.1", "type": "Primary", "severity": "Medium" },
    { "icd10": "F41.1", "type": "Additional" },
    { "icd10": "Z59.00", "type": "Provisional" }
  ]
}
```

Keep `clientId` a string and list diagnoses in document order. `type` accepts `Primary`, `Additional`, or `Provisional`. `severity` accepts `Low`, `Medium`, or `High`. Omit it or use an empty string for blank severity.

The take-home examples include the live A–D batch, the corrected D request, the 13-client simulation, and the rejected uploads used by the queue tests. [JSON examples](examples/smartcare/README.md)

### File a list of clients

In the [demo launcher](#run-the-live-sandbox-demo), upload an array of client records or an object with a `clients` array.

```json
{
  "clients": [
    { "clientId": "14824", "diagnoses": [{ "icd10": "F33.1", "type": "Primary", "severity": "Low" }] },
    { "clientId": "14838", "diagnoses": [{ "icd10": "F41.1", "type": "Primary" }, { "icd10": "Z59.00", "type": "Additional" }] }
  ]
}
```

The launcher validates every record before saving the batch locally. If a record is invalid or repeats a client ID, correct the reported entry and upload the file again. The batch list shows each client's filing status and the next queued client in file order.

1. Open the matching client in SmartCare. In the filing queue, review the diagnosis rows, check the chart, any Flag Alert, and Unsaved Changes, then click **File unsigned draft**.
2. Wait for the result. Check the verified document ID or review any error shown for that client. Open the next chart to continue. Use **Retry** after review to resolve an individual filing. The queue keeps each client's result across launcher restarts.

For a failed filing, **Dismiss** hides the explanation. **Show failure details** reopens it, and the outcome stays in **Filing history**. To fix an input that has no verified draft, choose **Upload corrected JSON**, review the rows on the matching chart, and select **File corrected draft**. The queue keeps the original and corrected inputs with their respective outcomes. A verified draft uses **Refile corrected JSON**.

Each draft receives the ordered ICD-10 codes, types, and severities. Extra fields in a client record are retained in that client's **Filing history**. Use the SmartCare form directly for fields outside the filing schema, such as Remission or Rule Out. The standalone bookmark and TypeScript API take one client record per call.

### Read batch results from the launcher

Use **Download results JSON** for a batch, or call `await window.getSmartCareBatchResults()` in the signed-in launcher tab with a chart open. The call returns one report per imported batch for the current operator, including archived entries. Each case includes `clientId`, `submitted`, the latest `status`, `filed`, `needsAttention`, and `nextAction`. Results also include a document ID, failing ICD-10 code, and explanation when available. `submitted` means the launcher started a filing attempt. `filed` means SmartCare verified an unsigned draft, including an existing matching draft reported as `already_filed`.

The batch list highlights **Error** and **Earlier error** in yellow. A successful retry keeps the earlier explanation visible. The JSON includes the most recent failure in `lastFailure`, with a short `summary`, full `reason` when recorded, and input version. The `attempts` array preserves the outcome for each submission in order.

Verified requests in a batch appear in **Batch filing history**. Queued and unsuccessful requests remain in the active batch list. Both views can download the report for the whole batch. Click **×** next to the batch to archive its remaining requests once each has an outcome. Archiving keeps the request data and results in the launcher and leaves the saved SmartCare documents as they are.

## Call filing from TypeScript

The browser build supports the exact Appleseed training assignment scope. Deployment enrollment elsewhere requires integration-owner approval of the scope and each operation. See the [request inventory](docs/smartcare-request-inventory.md).

`npm run build` compiles the TypeScript API to `dist/smartcare-api.mjs` and `dist/smartcare-core.js` for the browser. Keep `dist/smartcare-api.d.mts` alongside the API module when compiling your TypeScript integration. The compiled caller runs in the original signed-in SmartCare training tab, with the intended chart open and any Flag Alert reviewed. This example assumes `dist/` is next to your caller.

```ts
import { fileDiagnosisDraft, type SmartCareFilingInput } from "./dist/smartcare-api.mjs";

export async function fileReviewedDiagnoses(reviewedOutput: SmartCareFilingInput) {
  return fileDiagnosisDraft(reviewedOutput, { reviewedAssignmentPending: true });
}
```

Pass the same `{ clientId, diagnoses }` object as the JSON example above. The call reads that object directly and resolves to the filing result. Use `status` to decide how to proceed. Both `filed` and `already_filed` include the verified `documentId`. A changed input can include `checkpointChanges`, and `recovery_required` includes a `reason` and may include `pendingReviewId` for clinician review.

Pass `reviewedAssignmentPending: true` after the operator reviews the native Unsaved Changes list for the chart. The optional `onTiming` callback provides progress and request timings. After reviewing and discarding an identified pending item in SmartCare, reopen Unsaved Changes and pass `confirmedDiscardedPendingId` with that item’s ID on the corrected retry.

## Verify the result

- `filed` reports the ID of a validated In Progress draft after independent readback. `already_filed` confirms an identical rerun or an exact existing draft after training validation and fresh readback. [Assignment results](docs/smartcare-exploration.md#live-bookmark-run)
- `filing_blocked` or `draft_conflict` can mean there is existing pending work, a conflicting draft, or an exact draft whose validation evidence is unavailable in this profile. Review the current Documents and Unsaved Changes lists.
- `recovery_required` means the outcome needs review. Reopen the original deployment, clinic, and chart with the same operator and browser profile. Preserve the filing checkpoint. If Psyrin identifies a pending item for review, compare the chart and ordered rows with the original input before discarding it in SmartCare. For an unconfirmed save, review Documents and Unsaved Changes in SmartCare. [Manual recovery steps](docs/smartcare-manual-workflow.md#6-recover-from-a-lost-session-stalled-save-or-interrupted-edit)

Use SmartCare to make in-place corrections to a completed filing or discard a verified pending item. An uncertain save stops for review if the stored result cannot be verified safely.

For a manual check in SmartCare, reopen the reported document from **Documents** and verify its status and diagnosis rows. [Walkthrough](docs/smartcare-manual-workflow.md#3-create-and-save-an-unsigned-draft)

## Local checks

Run `npm run typecheck` for a standalone TypeScript check. In a Git checkout with Make and Python 3, `make verify` runs the type check and tests. `make submission` also builds the project and runs security scans. The [findings](docs/smartcare-exploration.md) mark which outcomes were observed in the training portal or in simulation.

## Additional commands

Run these from the repository root after `npm ci`. The demos open Chrome and run until you close the window.

| Command | What it does |
|---|---|
| `npm run demo` | Opens the live sandbox launcher. It builds its own runner from Git history, so it does not need `npm run build`. |
| `npm run demo:local` | Builds the project and opens the local simulation. It sends no requests to SmartCare. |
| `npm run demo:local -- --simulate-corrections` | Builds the project and runs the pinned sandbox runner against the local fixture. |
| `npm run build` | Writes the bookmark launcher `dist/open-smartcare-panel.html` and the TypeScript API files to `dist/`. |
| `npm run typecheck` | Checks the TypeScript without building. |
| `npm test` | Builds the project and runs the test suite. |
| `make verify` | Runs the type check and tests. |
| `make submission` | Builds the project and runs the tests and security scans. |

For a custom Chrome location, set `CHROME_PATH` on any demo command, for example `CHROME_PATH=/usr/bin/chromium npm run demo:local`.
