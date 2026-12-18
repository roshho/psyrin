# Architecture

The **minimal** profile uses the root Makefile as its development interface. The installed options and template release are recorded in `.dev-kit/manifest.json`.

- Backend projects contain the FastAPI service and Python checks in `backend/`.
- Frontend projects contain the React application and TypeScript checks in `frontend/`.
- Full-stack projects use relative `/api/` paths and a development or container reverse proxy. Browser regression tests live in `tests/e2e/`.
- Write durable decisions in `docs/adr/` and keep the feature map aligned with runnable checks as the application changes.

## SmartCare scripts

The TypeScript sources live in `scripts/` and compile once to browser scripts in `dist/`. The build joins those emitted scripts in dependency order to assemble the two browser bundles. `smartcare-readback.ts` checks saved SmartCare documents and all-date pagination over HTTP. `smartcare-preflight.ts` validates input and resolves catalog entries. `smartcare-file.ts` coordinates unsigned filing, records ownership in the browser, and verifies the result or restoration against SmartCare.

The `dist/smartcare.js` bundle includes `smartcare-panel.ts`. The panel accepts a JSON file and shows per-run timings and recovery prompts.

The browser module `dist/smartcare-api.mjs` loads `dist/smartcare-core.js` and exports `fileDiagnosisDraft` for callers with an in-memory diagnosis object. The panel and API use the same filing routine and browser checkpoint. The API uses the signed-in training tab's session and chart context.

`npm run demo:local` opens the panel in a dedicated simulation profile and serves the simulated chart and responses through Chrome’s debugging pipe. Adding `-- --simulate-corrections` uses the pinned sandbox runner in a separate simulation profile. The fixture and its browser checkpoints start fresh on each launch. The queue retains the filing inputs and their last reported outcomes.

`npm run demo` opens the training portal in a dedicated Chrome profile. It builds the pinned assignment runner with `scripts/smartcare-sandbox.patch` and caches it with the current panel in `dist/`. It loads the runner only after a chart opens in the exact SmartCare training application. Scoped same-origin HTTP requests use the signed-in browser session. The dedicated profile preserves filing checkpoints across restarts. The sandbox runner scopes its pending-item handling to the selected training chart and preserves the previously recorded work on scratch client `14815`.

Each launcher keeps a versioned filing queue in a private file below its profile. The panel reaches the queue through the launcher’s debugging pipe on the authorized chart page. The launcher resolves the current operator and client before listing or changing entries and saves a filing attempt before invoking the runner. Each attempt identifies the immutable input version it used. Checked refiling binds confirmation to the selected entry's verified document and checkpoint. Before updating, the pinned runner checks the saved rows, status, revision, and attributable pending edit. Archiving acts on the local queue and retains the browser checkpoint.

A batch upload saves all validated client entries in one queue update. The batch overview shows the operator's client IDs and outcomes. The diagnosis input and filing controls follow the open chart. The launcher permits one unfinished attempt per batch, including across chart switches and page reloads. Each client keeps its own filing history and recovery checkpoint. A verified result and its automatic archive are saved together. Starting another attempt from an automatically archived request reopens it in the active queue, where it stays if the attempt needs review.

`smartcare-readback.ts` owns the shared request boundary for the current browser bundle and TypeScript API. See the [deployment and operation approval decision](docs/adr/0003-require-reviewed-evidence-for-smartcare-operations.md) and the [request inventory](docs/smartcare-request-inventory.md).
