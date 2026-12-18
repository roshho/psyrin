# SmartCare diagnosis filing

File an unsigned Diagnosis Document in the SmartCare training portal from a JSON file. See the [assignment brief](docs/instructions.md) and the [findings from the training runs](docs/smartcare-exploration.md).

The current build ships with an empty deployment policy and sends no SmartCare requests. An integration-owner-approved deployment can enroll exact catalog lookup and chart-scoped Documents readback. Filing and recovery await operation-specific verification. See the [request inventory](docs/smartcare-request-inventory.md).

## Run the filing script

Use Node.js 24 and a Chromium browser with Web Locks support. The script runs in the original signed-in SmartCare tab to reuse its authenticated session and chart context. It files over HTTP, using the requests SmartCare uses for staging, validation, saving, and readback.

1. Run `npm ci` and `npm run build` from the repository root.
2. Sign in to the training portal using the sandbox credentials from the handout. Open the intended client chart and review any Flag Alert.
3. Paste the contents of `dist/smartcare.js` into that tab's developer console. The build combines the TypeScript sources in [scripts](scripts/) into one browser script.
4. Choose the JSON file in the panel, confirm the chart review, and select **File unsigned draft**. The overlay blocks interaction with the current page until the result is ready. After a verified result, the clinician can open, review, and sign the draft in SmartCare.

Save this example as a JSON file for client A.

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

- `filed` reports the ID of a validated In Progress draft after independent readback. `already_filed` confirms the same draft on an identical rerun with its recorded filing checkpoint. In training, client A filed document `346618` and the identical rerun returned the same ID. [Assignment results](docs/smartcare-exploration.md#assignment-runs)
- `filing_blocked` or `draft_conflict` can mean there is existing pending work, a conflicting draft, or an exact draft whose validation evidence is unavailable in this profile. Review the current Documents and Unsaved Changes lists.
- `recovery_required` means the outcome needs review. Reopen the original deployment, clinic, and chart with the same operator and browser profile. Preserve the filing checkpoint. If Psyrin identifies a pending item for review, compare the chart and ordered rows with the original input before discarding it in SmartCare. For an unconfirmed save, review Documents and Unsaved Changes in SmartCare. [Manual recovery steps](docs/smartcare-manual-workflow.md#6-recover-from-a-lost-session-stalled-save-or-interrupted-edit)

The bundle exposes `smartCareOpenPanel()` to reopen the panel, `smartCarePreflight()` for read-only checks, and `smartCareFile(file)` for a `File` or JSON `Blob`. Use `smartCareReadback({ clientId: "14824", allDates: true })` to verify the all-date list. Add a `documentId` and the input's `diagnoses` to compare the stored rows.

## Local checks

Run `npm run typecheck` and `npm test` to check the TypeScript and run the simulated HTTP tests. In a Git checkout, `make verify` runs those checks and `make submission` adds the build and security scans. The [findings](docs/smartcare-exploration.md) mark which outcomes were observed in the training portal or in simulation.
