# Architecture

The **minimal** profile uses the root Makefile as its development interface. The installed options and template release are recorded in `.dev-kit/manifest.json`.

- Backend projects contain the FastAPI service and Python checks in `backend/`.
- Frontend projects contain the React application and TypeScript checks in `frontend/`.
- Full-stack projects use relative `/api/` paths and a development or container reverse proxy. Browser regression tests live in `tests/e2e/`.
- Write durable decisions in `docs/adr/` and keep the feature map aligned with runnable checks as the application changes.

## SmartCare scripts

The TypeScript sources live in `scripts/` and compile to browser scripts in `dist/`. `smartcare-readback.ts` checks saved SmartCare documents and all-date pagination over HTTP. `smartcare-preflight.ts` validates JSON input and resolves catalog entries. `smartcare-file.ts` coordinates unsigned filing, records ownership in the browser, and verifies the result or restoration against SmartCare. Local tests in `tests/` use simulated SmartCare responses.
