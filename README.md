<img src="assets/icon.svg" width="64" height="64" alt="">

# psyrin

Starter repository for the SmartCare diagnosis-filing take-home assignment. The [assignment brief](docs/sandbox-user-d.pdf) contains the requirements and deliverables. The sandbox login and one-time password link are available in the original handout.

## SmartCare manual walkthrough

The [illustrated workflow](docs/smartcare-manual-workflow.md) covers finding a chart, checking existing documents, filing and validating a draft, and recovering a pending edit.

## SmartCare readback

Build the [TypeScript readback probe](scripts/smartcare-readback.ts) with `npm ci` followed by `npm run build`. Open the target chart in the signed-in training portal and paste `dist/smartcare-readback.js` into the browser console. It uses the browser's current session to read the Documents list and the stored rows for an In Progress Diagnosis Document.

```js
await smartCareReadback({ clientId: "14815" });
await smartCareReadback({ clientId: "14815", documentId: "346567" });
```

Pass a `diagnoses` array from the assignment input along with the document ID to get `verified` or `mismatch`. The list is the result SmartCare returned for that request. A missing row alone does not establish that no draft exists.

The [scratch-client findings](docs/smartcare-exploration.md) describe the save sequence and what to check when a run is interrupted.

## File a Diagnosis Document

The filing script runs in the signed-in SmartCare training tab so it can make direct HTTP requests with the current browser session and chart context. Use a Chromium browser with Web Locks support to prevent overlapping runs for the same chart in that browser profile.

1. Run `npm ci` and `npm run build` from the repository root.
2. Sign in to the SmartCare training portal, open the chart for the input's `clientId`, and review any Flag Alert.
3. Paste the contents of `dist/smartcare-readback.js`, `dist/smartcare-preflight.js`, and `dist/smartcare-file.js` into the console in that order.
4. Run `await smartCareFile()` and choose a JSON file in the [assignment input format](docs/instructions.md). You can also pass a `File` or a JSON `Blob` as the argument. Use `await smartCarePreflight()` to review the catalog and any existing drafts before filing.

The JSON contains `clientId` as a string of digits and a nonempty `diagnoses` array in document order. Each diagnosis supplies `icd10` and `type`. Omit `severity` to leave it blank in SmartCare.

- `filed` returns the independently verified In Progress document ID. `already_filed` confirms the same validated draft is the only In Progress Diagnosis Document on an identical rerun. For client A, use `await smartCareReadback({ clientId: "14824", allDates: true })` to check the Documents list and count.
- `filing_blocked` with a `matchingDocumentId` means the existing draft has the requested rows and unsigned validation evidence for that stored version is unavailable. The result also reports any pending work found. The script leaves the draft and any pending work intact.
- `input_cancelled` means the file picker was dismissed. Invalid input, an unresolved catalog mapping, a session or chart problem, and a draft conflict each stop the filing. `filing_failed` means the script confirmed restoration of the starting state.
- `recovery_required` means the run could not safely confirm or restore the result. Reopen the correct chart in the same signed-in browser profile, where the filing attempt is recorded, and inspect Documents and Unsaved Changes. A corrected retry can restore a verified unfinished saved draft. If Unsaved Changes shows a recorded autosave, the list can confirm its ID only. The script preserves the item and journal for operator review.
- Changed input for a verified filing returns `draft_conflict` with the recorded document ID and the reason the correction stopped. In-place correction requires proof that a saved edit can be reversed on the same draft.

### Client A evidence

The recorded training-portal run left client `14824` with validated, unsigned Diagnosis Document `346618` in In Progress status. The identical rerun returned `already_filed` for the same ID, and the all-date list showed one Diagnosis Document. [Training findings](docs/smartcare-exploration.md)

`npm test` exercises clean creation and the identical rerun with A's standard JSON against simulated SmartCare HTTP responses. It checks the stored client, document ID, version, status, validation response, and exact ordered rows. [Filing tests](tests/smartcare-filing.test.cjs)

## Development setup

This repository uses the dev-kit `minimal` profile. After cloning, run the following from the repository root.

```sh
git submodule update --init
./docs/github/dev-kit/bin/dev-kit doctor
make setup
make verify
```

`make setup` installs the root TypeScript package from its lockfile. `make verify` runs its typecheck and simulated HTTP tests, which you can also run with `npm run typecheck` and `npm test`.

Created in [T3 Code](https://t3.codes).
