# SmartCare diagnosis filing

File an unsigned Diagnosis Document in the SmartCare training portal from a JSON file. See the [assignment brief](docs/instructions.md) and the [findings from the training runs](docs/smartcare-exploration.md).

## Build and test locally

Install Node.js 24, then run these commands from the repository root. `npm ci` installs the versions pinned in [package-lock.json](package-lock.json).

```sh
npm ci
npm test
```

`npm test` builds the browser bundle at `dist/smartcare.js` and runs the filing and recovery tests against simulated SmartCare responses. The tests run entirely in Node.js. To rebuild just the browser files after installing dependencies, run `npm run build`.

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

Keep `clientId` a string and list diagnoses in document order. Omit `severity` to leave it blank.

## Call filing from TypeScript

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

The bundle exposes `smartCareOpenPanel()` to reopen the panel, `smartCarePreflight()` for read-only checks, and `smartCareFile(file)` for a `File` or JSON `Blob`. Use `smartCareReadback({ clientId: "14824", allDates: true })` to verify the all-date list. Add a `documentId` and the input's `diagnoses` to compare the stored rows.

## Local checks

Run `npm run typecheck` for a standalone TypeScript check. In a Git checkout with Make and Python 3, `make verify` runs the type check and tests. `make submission` also builds the project and runs security scans. The [findings](docs/smartcare-exploration.md) mark which outcomes were observed in the training portal or in simulation.
