# Architecture

The **minimal** profile uses the root Makefile as its development interface. The installed options and template release are recorded in `.dev-kit/manifest.json`.

- Backend projects contain the FastAPI service and Python checks in `backend/`.
- Frontend projects contain the React application and TypeScript checks in `frontend/`.
- Full-stack projects use relative `/api/` paths and a development or container reverse proxy. Browser regression tests live in `tests/e2e/`.
- Write durable decisions in `docs/adr/` and keep the feature map aligned with runnable checks as the application changes.
