---
name: init-project
description: Initialize the development kit in a new or existing repository. Use when asked to bootstrap a project, choose a dev-kit profile, or add the kit's verification and local workflow to existing code.
---

# Initialize a development project

1. Inspect the target directory, Git root, existing docs and build manifests. In an existing repository, choose the profile that fits its stack and preview conflicts before writing.
2. Use `minimal` for a workflow-only kit, `backend` for FastAPI, `frontend` for React, or `fullstack` for both. Ask only about consequential decisions such as ownership of an existing entry point or whether persistence is necessary. Docker and PostgreSQL are opt-in.
3. Run `dev-kit init <directory> --profile <profile> --dry-run`. Review preserved files, then run the same command without the preview flag. Use the claimed entry points in the generated project. Reconcile colliding user files explicitly before treating the added workflow as ready.
4. In a new project, run `git init` if authorized. Use `docs/agents/` for the local Markdown tracker conventions. Reuse installed upstream skills. For missing optional integrations, use `dev-kit integrations list` and review the source before installation.
5. Run `dev-kit doctor`, `make setup`, and `make verify` in the project. Obtain approval for any global tool installs and Git hook activation where required. Report the selected profile, preserved files that affect verification, commands executed, results, and any blockers.
