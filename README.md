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

- `filed` returns the independently verified In Progress document ID. `already_filed` confirms the recorded, validated draft on an identical rerun.
- Invalid input, unresolved catalog mappings, session or chart problems, and draft conflicts stop the filing. `filing_failed` reports a failed attempt whose starting state was restored.
- `recovery_required` means the run could not safely confirm or restore the result. Use the same browser profile for a retry because ownership is recorded there. A retry can discard a confirmed pending item or restore a confirmed, unfinished filing before applying corrected input. An unknown write outcome or an unexpected edit requires operator review.

An exact match with no filing record is reported by preflight. The script requires unsigned validation that can be attributed to the same document before treating it as a successful repeat. See the [findings](docs/smartcare-exploration.md) for the live results and recovery limits.

## Development setup

This repository uses the dev-kit `minimal` profile. After cloning, run the following from the repository root.

```sh
git submodule update --init
./docs/github/dev-kit/bin/dev-kit doctor
make setup
make verify
npm ci
npm test
```

Created in [T3 Code](https://t3.codes).
