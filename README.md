# SmartCare diagnosis filing

The SmartCare browser runner takes a JSON diagnosis update and files a verified unsigned Diagnosis Document. See the [assignment brief](docs/instructions.md) and the [findings from the training runs](docs/smartcare-exploration.md).

## Run the live sandbox demo

Use a full Git clone with Node.js 24 and Chrome installed. Run these commands from the repository root.

```sh
npm ci
npm run demo
```

1. Sign in to SmartCare in the launcher window, open scratch client `14815` or the assigned training chart, and review any Flag Alert.
2. Click **Use sample JSON** in the panel or select your own diagnosis file to add it to the filing queue. Select the entry, confirm the chart review, and click **File unsigned draft**.
3. After the panel reports **Filed**, reopen the reported document in SmartCare’s **Documents** list and check that it is **In Progress**. Confirm chart review again and use **Retry** on the selected entry to verify the same draft.
4. To update a verified filing-owned draft, choose **Refile corrected JSON** and review the ordered rows and target document. Confirm chart review and click **Confirm refile**. Review **Documents** and **Unsaved Changes** if the filing reports a conflict or requires recovery.

**Filing history** keeps the original JSON and each submitted amendment with their outcomes. **Clear** archives a request locally. Select **Show archived requests** to review it later.

The launcher builds the earlier assignment runner from a pinned commit and loads it in the signed-in training tab. In-tab HTTP requests use SmartCare’s browser-managed session and current chart. The demo keeps its own Chrome profile so a retry can recover its filing checkpoint. Set `CHROME_PATH` if Chrome is installed at a custom location. The scratch sample uses `F33.1` Primary with Low severity and `F41.1` Additional. [Live verification](docs/smartcare-exploration.md#live-launcher-verification)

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
4. Open **Filing history** to compare the original, verified correction, and blocked amendment. Click **Clear** and select **Show archived requests** to see the retained history.

The correction simulation has its own Chrome profile and queue. Restarting it resets the simulated chart and browser filing checkpoints, and retains its local queue history.

## Build and test locally

Install Node.js 24 and Chrome, then run these commands from the repository root. `npm ci` installs the versions pinned in [package-lock.json](package-lock.json).

```sh
npm ci
npm test
```

`npm test` builds the browser files and runs the filing and recovery tests against simulated SmartCare responses. The launcher queue tests open headless Chrome and use the same simulated chart. Set `CHROME_PATH` for a custom Chrome installation. To build the browser files without running the tests, run `npm run build`.

## Diagnosis JSON

The simulated workflow uses the same input format as the browser panel and TypeScript API. This is the example for training client A.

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

Keep `clientId` a string and list diagnoses in document order. Omit `severity` to leave it blank.

## Call filing from TypeScript

The default build ships with an empty deployment policy and sends zero requests to SmartCare. Integration-owner approval can enable exact catalog lookup and chart-scoped Documents readback. Live filing and recovery require further operation-specific verification. See the [request inventory](docs/smartcare-request-inventory.md).

`npm run build` compiles the TypeScript API to `dist/smartcare-api.mjs` and `dist/smartcare-core.js` for the browser. Keep `dist/smartcare-api.d.mts` alongside the API module when compiling your TypeScript integration. The compiled caller runs in the original signed-in SmartCare training tab, with the intended chart open and any Flag Alert reviewed. This example assumes `dist/` is next to your caller.

```ts
import { fileDiagnosisDraft, type SmartCareFilingInput } from "./dist/smartcare-api.mjs";

export async function fileReviewedDiagnoses(reviewedOutput: SmartCareFilingInput) {
  return fileDiagnosisDraft(reviewedOutput);
}
```

Pass the same `{ clientId, diagnoses }` object as the JSON example above. The call reads that object directly and resolves to the filing result. Use `status` to decide how to proceed. Both `filed` and `already_filed` include the verified `documentId`. A changed input can include `checkpointChanges`, and `recovery_required` includes a `reason` and may include `pendingReviewId` for clinician review.

An optional second argument accepts `onTiming` for progress and request timings. After a clinician has verified and discarded the pending item described under [Verify the result](#verify-the-result), pass `confirmedDiscardedPendingId` with the reported ID on the corrected retry. A server-side workflow can hand the diagnosis object to its browser integration to make the call using the clinician's SmartCare session.

## Verify the result

These statuses describe the guarded filing workflow exercised by the local simulations. The [training findings](docs/smartcare-exploration.md) document earlier training runs separately.

- `filed` reports the ID of a validated In Progress draft after independent readback. `already_filed` confirms the same draft on an identical rerun with its recorded filing checkpoint. In training, client A filed document `346618` and the identical rerun returned the same ID. [Assignment results](docs/smartcare-exploration.md#assignment-runs)
- `filing_blocked` or `draft_conflict` can mean there is existing pending work, a conflicting draft, or an exact draft whose validation evidence is unavailable in this profile. Review the current Documents and Unsaved Changes lists.
- `recovery_required` means the outcome needs review. Reopen the original deployment, clinic, and chart with the same operator and browser profile. Preserve the filing checkpoint. If Psyrin identifies a pending item for review, compare the chart and ordered rows with the original input before discarding it in SmartCare. For an unconfirmed save, review Documents and Unsaved Changes in SmartCare. [Manual recovery steps](docs/smartcare-manual-workflow.md#6-recover-from-a-lost-session-stalled-save-or-interrupted-edit)

In-place corrections, standalone validation of an existing draft, and automated pending-item deletion require their own server-side scope and effect guarantees. Use the clinician's SmartCare workflow for those actions until the operations are approved.

For a manual check in SmartCare, reopen the reported document from **Documents** and verify its status and diagnosis rows. [Walkthrough](docs/smartcare-manual-workflow.md#3-create-and-save-an-unsigned-draft)

## Local checks

Run `npm run typecheck` for a standalone TypeScript check. In a Git checkout with Make and Python 3, `make verify` runs the type check and tests. `make submission` also builds the project and runs security scans. The [findings](docs/smartcare-exploration.md) mark which outcomes were observed in the training portal or in simulation.
