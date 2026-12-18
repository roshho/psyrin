# Architecture

The **minimal** profile uses the root Makefile as its development interface. The installed options and template release are recorded in `.dev-kit/manifest.json`.

- Backend projects contain the FastAPI service and Python checks in `backend/`.
- Frontend projects contain the React application and TypeScript checks in `frontend/`.
- Full-stack projects use relative `/api/` paths and a development or container reverse proxy. Browser regression tests live in `tests/e2e/`.
- Write durable decisions in `docs/adr/` and keep the feature map aligned with runnable checks as the application changes.

## SmartCare scripts

The TypeScript sources live in `scripts/` and compile to browser scripts in `dist/`. `smartcare-readback.ts` checks saved SmartCare documents and all-date pagination over HTTP. `smartcare-preflight.ts` validates input and resolves catalog entries. `smartcare-file.ts` coordinates unsigned filing, records ownership in the browser, and verifies the result or restoration against SmartCare. The `dist/smartcare.js` bundle includes `smartcare-panel.ts`, which invokes filing with a selected JSON file and displays its per-run timings and recovery prompts. The browser module `dist/smartcare-api.mjs` loads `dist/smartcare-core.js` and exports `fileDiagnosisDraft` for callers with an in-memory diagnosis object. Both entry points use the same filing routine and checkpoint in the signed-in tab. Local tests in `tests/` use simulated SmartCare responses.

`smartcare-readback.ts` also owns the shared request boundary and deployment policy used by every entry point. See the [deployment and operation approval decision](docs/adr/0003-require-reviewed-evidence-for-smartcare-operations.md) and the [request inventory](docs/smartcare-request-inventory.md).
