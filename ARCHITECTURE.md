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

`npm run demo:local` opens the panel in a temporary Chrome profile and serves the simulated chart and responses through a local debugging pipe. It reuses the filing test fixture and serves the simulation-enabled bundle only on its synthetic origin. The fixture keeps drafts in memory and starts with an empty chart on each launch.

`npm run demo` opens the training portal in a dedicated Chrome profile. It builds the pinned assignment runner with `scripts/smartcare-sandbox.patch` and caches the compiled result in `dist/` by commit, patch, build script, and compiler version. It loads the runner only after a chart opens in the exact SmartCare training application. Scoped same-origin HTTP requests use the signed-in browser session. The dedicated profile preserves filing checkpoints across restarts. The sandbox runner scopes its pending-item handling to the selected training chart and preserves the previously recorded work on scratch client `14815`.

`smartcare-readback.ts` owns the shared request boundary for the current browser bundle and TypeScript API. See the [deployment and operation approval decision](docs/adr/0003-require-reviewed-evidence-for-smartcare-operations.md) and the [request inventory](docs/smartcare-request-inventory.md).
