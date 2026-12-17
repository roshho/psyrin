#!/usr/bin/env bash
# Install exact scanner versions on a Linux x86-64 GitHub-hosted runner.
set -euo pipefail
: "${RUNNER_TEMP:?RUNNER_TEMP is required}" "${GITHUB_PATH:?GITHUB_PATH is required}"

scanner_bin="$RUNNER_TEMP/dev-kit-bin"
archive="$RUNNER_TEMP/gitleaks.tar.gz"
install -d "$scanner_bin"
curl --fail --silent --show-error --location --output "$archive" https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
printf '%s  %s\n' '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb' "$archive" | sha256sum --check --strict
tar -xzf "$archive" -C "$scanner_bin" gitleaks
UV_TOOL_BIN_DIR="$scanner_bin" uv tool install --python 3.12 'semgrep==1.189.0'
printf '%s\n' "$scanner_bin" >> "$GITHUB_PATH"
