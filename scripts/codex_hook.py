#!/usr/bin/env python3
"""Codex lifecycle handlers. Persist fingerprints and optional audit metadata locally."""

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from dev_checks import CheckError, REF_OID, ROOT, git, scan_secrets, split_paths, stop_group, tool

SCRATCH = ROOT / ".scratch"
STATE = SCRATCH / "codex-state"
DOCS = {".md", ".mdx", ".rst", ".adoc", ".txt", ".png", ".svg", ".jpg", ".webp"}
CONTINUATION = (
    "Dev-kit completion verification failed. Run `dev-kit check` or `python3 scripts/dev_checks.py verify`, "
    "correct any failures, and rerun it. Report any unresolved required checks."
)


def private_directory(path):
    if path.is_symlink():
        raise CheckError("Codex hook state directory is a symlink.")
    path.mkdir(mode=0o700, exist_ok=True)


def local_state(session):
    if not isinstance(session, str) or not session:
        raise CheckError("Codex hook did not supply a session ID.")
    private_directory(SCRATCH)
    private_directory(STATE)
    return STATE / f"{hashlib.sha256(session.encode()).hexdigest()}.json"


def read_state(path):
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(descriptor) as file:
        return json.load(file)


def save_state(path, state):
    descriptor, name = tempfile.mkstemp(dir=STATE)
    try:
        with os.fdopen(descriptor, "w") as file:
            json.dump(state, file)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def audit(event, outcome):
    if os.environ.get("DEV_KIT_AUDIT") != "1":
        return
    try:
        private_directory(SCRATCH)
        descriptor = os.open(SCRATCH / "codex-hooks.jsonl", os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "a") as file:
            record = {"type": "devkit.hook", "event": event, "outcome": outcome,
                      "at": datetime.now(timezone.utc).isoformat()}
            file.write(json.dumps(record, separators=(",", ":")) + "\n")
    except (OSError, CheckError):
        print("dev-kit: optional hook audit metadata could not be saved.", file=sys.stderr)


def digest_file(path):
    if path.is_symlink():
        return hashlib.sha256(os.fsencode(os.readlink(path))).hexdigest()
    if path.is_file() and path.resolve().is_relative_to(ROOT):
        digest = hashlib.sha256()
        with path.open("rb") as file:
            for block in iter(lambda: file.read(65536), b""):
                digest.update(block)
        return digest.hexdigest()
    return None


def snapshot():
    result = subprocess.run([tool("git"), "rev-parse", "--verify", "HEAD"], cwd=ROOT, capture_output=True)
    head = result.stdout.decode().strip() if result.returncode == 0 else ""
    dirty = split_paths(git("diff", "--name-only", "--no-renames", "-z"))
    dirty |= split_paths(git("ls-files", "--others", "--exclude-standard", "-z"))
    staged = split_paths(git("diff", "--cached", "--name-only", "--no-renames", "-z"))
    index = {}
    if staged:
        for entry in git("ls-files", "--stage", "-z").split(b"\0"):
            if entry:
                mode, name = entry.split(b"\t", 1)
                key = os.fsdecode(name)
                if key in staged:
                    index.setdefault(key, []).append(mode.decode())
    files = {name: [digest_file(ROOT / name), index.get(name)] for name in sorted(dirty | staged)}
    return {"head": head, "files": files}


def material(path):
    parts = Path(path).parts
    return (
        Path(path).suffix.lower() not in DOCS
        and parts[0] not in {"artifacts", ".scratch", "docs"}
    )


def changed_since(before, after):
    names = set(before["files"]) | set(after["files"])
    changed = {name for name in names if before["files"].get(name) != after["files"].get(name)}
    if before["head"] != after["head"]:
        if before["head"] and after["head"]:
            if not REF_OID.fullmatch(before["head"]) or not REF_OID.fullmatch(after["head"]):
                raise CheckError("Codex hook state contains an invalid Git object ID.")
            changed |= split_paths(git("diff", "--name-only", "--no-renames", "-z", before["head"], after["head"]))
        else:
            changed |= split_paths(git("ls-files", "-z"))
    return {name for name in changed if material(name)}


def check(*args, timeout):
    for target in args:
        command = ["python3", "scripts/dev_checks.py", target]
        process = subprocess.Popen([sys.executable, *command[1:]], cwd=ROOT, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            code = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            stop_group(process)
            return f"`{' '.join(command)}` timed out after {timeout} seconds."
        if code:
            return f"`{' '.join(command)}` exited with status {code}. Run it directly for diagnostics."
    return None


def prompt_hook(payload, path):
    prompt = payload.get("prompt")
    if not isinstance(prompt, str):
        raise CheckError("Codex hook did not supply prompt text.")
    try:
        result = scan_secrets("stdin", data=prompt.encode(), quiet=True)
    except (CheckError, OSError, subprocess.SubprocessError):
        result = None
    if result == 23:
        audit("UserPromptSubmit", "secret-blocked")
        return {"decision": "block", "reason": "Prompt may contain a secret. Remove the credential and resubmit."}
    if result != 0:
        audit("UserPromptSubmit", "scanner-unavailable")
        return {"decision": "block", "reason": "Prompt secret screening could not run. Install or repair Gitleaks and retry."}
    state = read_state(path)
    if state and state.get("continued") and prompt in {CONTINUATION, state.get("continuation")}:
        state["turn"] = payload.get("turn_id")
    else:
        state = {"turn": payload.get("turn_id"), "baseline": snapshot(), "continued": False}
    save_state(path, state)
    audit("UserPromptSubmit", "screened")
    return {}


def targeted_hook(payload, path):
    name = payload.get("tool_name")
    if name == "Bash":
        if os.environ.get("DEV_KIT_AUDIT") == "1":
            result = payload.get("tool_response")
            code = result.get("exit_code") if isinstance(result, dict) else None
            if type(code) is not int and isinstance(result, str):
                matched = re.search(r"^Process exited with code (-?\d+)\r?$", result, re.MULTILINE)
                code = int(matched[1]) if matched else None
            outcome = "tool-failed" if type(code) is int and code else "tool-finished"
            audit("PostToolUse", outcome)
        return {}
    state = read_state(path)
    if not state or state.get("turn") != payload.get("turn_id") or state.get("lint_attempted"):
        return {}
    changed = changed_since(state["baseline"], snapshot())
    python = any(name.startswith("backend/") and name.endswith(".py") for name in changed)
    frontend = any(name.startswith("frontend/") and Path(name).suffix in {".js", ".ts", ".jsx", ".tsx"} for name in changed)
    if not (python or frontend):
        return {}
    state["lint_attempted"] = True
    save_state(path, state)
    targets = [target for applies, target in ((python, "lint-backend"), (frontend, "lint-frontend")) if applies]
    problem = check(*targets, timeout=15)
    audit("PostToolUse", "lint-failed" if problem else "lint-passed")
    if problem:
        return {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": problem}}
    return {}


def stop_hook(payload, path):
    state = read_state(path)
    if not state or state.get("turn") != payload.get("turn_id"):
        audit("Stop", "baseline-unavailable")
        return {"systemMessage": "Dev-kit could not establish this turn's baseline. Run `dev-kit check` after code changes."}
    changed = changed_since(state["baseline"], snapshot())
    if not changed and not state.get("continued"):
        audit("Stop", "unchanged")
        return {}
    problem = check("verify", timeout=120)
    if not problem:
        audit("Stop", "verified")
        return {"systemMessage": "Dev-kit fast verification passed."}
    if payload.get("stop_hook_active") or state.get("continued"):
        audit("Stop", "unresolved")
        return {"systemMessage": f"Dev-kit verification remains unresolved. {problem}"}
    state["continued"] = True
    state["continuation"] = f"{CONTINUATION} {problem}"
    save_state(path, state)
    audit("Stop", "continuation-requested")
    return {"decision": "block", "reason": state["continuation"]}


HANDLERS = {"UserPromptSubmit": prompt_hook, "PostToolUse": targeted_hook, "Stop": stop_hook}


def main():
    event = None
    try:
        payload = json.load(sys.stdin)
        event = payload["hook_event_name"]
        if event not in HANDLERS:
            return
        path = local_state(payload.get("session_id"))
        result = HANDLERS[event](payload, path)
    except (KeyError, ValueError, TypeError, OSError, CheckError, subprocess.SubprocessError):
        message = "Dev-kit hook could not establish verification state. Check repository setup and run `dev-kit check`."
        result = {"decision": "block", "reason": message} if event == "UserPromptSubmit" else {"systemMessage": message}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
