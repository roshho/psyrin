# SmartCare diagnosis filing

File an unsigned Diagnosis Document in the SmartCare training portal from a JSON file. See the [assignment brief](docs/instructions.md) and the [findings from the training runs](docs/smartcare-exploration.md).

## Build and test locally

Install Node.js 24, then run these commands from the repository root. `npm ci` installs the versions pinned in [package-lock.json](package-lock.json).

```sh
npm ci
npm test
```

`npm test` builds the browser bundle at `dist/smartcare.js` and runs the filing and recovery tests against simulated SmartCare responses. The tests run entirely in Node.js. To rebuild just the browser files after installing dependencies, run `npm run build`.

## Open the panel in SmartCare

The default build ships with an empty deployment policy and sends zero requests to SmartCare. In a signed-in chart the panel shows **SmartCare deployment scope is unverified** and disables the file picker and submit button. Integration-owner approval can enable exact catalog lookup and chart-scoped Documents readback. Live filing and recovery require further operation-specific verification. See the [request inventory](docs/smartcare-request-inventory.md).

1. Build the browser files using the commands above.
2. In a Chromium browser with Web Locks support, sign in to the [SmartCare training portal](https://dtappleseedsc.smartcarenet.com/AppleseedSmartcareTrain) using the sandbox credentials from the handout. Open the intended client chart and review any Flag Alert.
3. Paste the contents of `dist/smartcare.js` into the developer console in that same tab. The panel opens automatically and reads the chart context from the signed-in session.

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

The bundle exposes `smartCareOpenPanel()` to reopen the panel, `smartCarePreflight()` for read-only checks, and `smartCareFile(file)` for a `File` or JSON `Blob`. Use `smartCareReadback({ clientId: "14824", allDates: true })` to verify the all-date list. Add a `documentId` and the input's `diagnoses` to compare the stored rows.

## Local checks

Run `npm run typecheck` for a standalone TypeScript check. In a Git checkout with Make and Python 3, `make verify` runs the type check and tests. `make submission` also builds the project and runs security scans. The [findings](docs/smartcare-exploration.md) mark which outcomes were observed in the training portal or in simulation.
