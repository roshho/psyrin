#!/usr/bin/env python3
"""Run project checks from Make, Git hooks, Codex hooks, and CI."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
INSTALL = {
    "docker": "Install Docker Engine with the Compose plugin or Docker Desktop.",
    "git": "Install Git with your OS package manager.",
    "gitleaks": "Install Gitleaks 8.30+ (brew install gitleaks, or use its GitHub releases).",
    "npm": "Install Node.js 24 with npm 11.",
    "semgrep": "Install Semgrep (brew install semgrep, or use an isolated Python tool environment).",
    "trivy": "Install Trivy (brew install trivy, or use its GitHub releases).",
    "uv": "Install uv 0.12.9+ (brew install uv, or see docs.astral.sh/uv/getting-started/installation/).",
}
VERIFY = ("format-check", "lint", "typecheck", "test")
REF_OID = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})\Z")


class CheckError(Exception):
    pass


def tool(name):
    path = shutil.which(name)
    if path is None:
        raise CheckError(f"Required tool {name} is missing. {INSTALL[name]}")
    return path


def run(*args, cwd=ROOT, capture=False, **options):
    command = [tool(args[0]), *args[1:]]
    result = subprocess.run(command, cwd=cwd, capture_output=capture, **options)
    if result.returncode:
        raise CheckError(f"{args[0]} {args[1]} failed (exit {result.returncode}).")
    return result.stdout


def git(*args):
    return run("git", *args, capture=True)


def split_paths(data):
    return {os.fsdecode(path) for path in data.split(b"\0") if path}


def prohibited(paths):
    def protected(path):
        parts = [part.lower() for part in Path(path).parts]
        name = parts[-1]
        if len(parts) == 2 and parts[0] in {".scratch", "artifacts"} and name in {".gitkeep", ".gitignore"}:
            return False
        if {".scratch", "artifacts", ".aws", ".ssh"}.intersection(parts):
            return True
        if parts[0] == ".dev-kit":
            return parts != [".dev-kit", "manifest.json"]
        if name == ".env" or name.startswith(".env."):
            return name not in {".env.example", ".env.sample", ".env.template"}
        return (
            name in {".netrc", ".npmrc.local", ".pypirc", "credentials.json", "id_rsa", "id_ed25519"}
            or name.endswith((".pem", ".key", ".p12", ".pfx", ".kdbx"))
            or ("transcript" in name and name.endswith((".json", ".jsonl")))
        )

    blocked = sorted(path for path in paths if protected(path))
    if blocked:
        names = ", ".join(ascii(path) for path in blocked[:10])
        raise CheckError(f"Protected paths are present ({len(blocked)}): {names}. Remove them from Git.")


def fresh_git_env():
    names = git("rev-parse", "--local-env-vars").decode().splitlines()
    return {name: value for name, value in os.environ.items() if name not in names}


def scan_secrets(kind, *args, data=None, quiet=False):
    return subprocess.run(
        [tool("gitleaks"), kind, "--no-banner", "--no-color", "--redact=100",
         "--exit-code=23", "--ignore-gitleaks-allow", "--config", str(ROOT / ".gitleaks.toml"), *args],
        cwd=ROOT,
        input=data,
        stdout=subprocess.DEVNULL if quiet else None,
        stderr=subprocess.DEVNULL if quiet else None,
        timeout=10 if kind == "stdin" else None,
    ).returncode


def require_secret_scan(kind, *args):
    result = scan_secrets(kind, *args)
    if result == 23:
        raise CheckError("Gitleaks detected a possible secret. Review the affected changes locally.")
    if result:
        raise CheckError(f"Gitleaks could not complete its scan (exit {result}).")


def scan_workspace():
    paths = split_paths(git("ls-files", "--cached", "--others", "--exclude-standard", "-z"))
    with tempfile.TemporaryDirectory(prefix="dev-kit-secrets-") as directory:
        snapshot = Path(directory)
        for name in sorted(paths):
            source = ROOT / name
            if source.is_file() and not source.is_symlink() and source.resolve().is_relative_to(ROOT):
                target = snapshot / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
        require_secret_scan("dir", str(snapshot))


def scan_history(*revisions):
    log_options = " ".join(("--full-history", "-m", "--no-ext-diff", "--no-textconv", *revisions))
    commits = git("rev-list", *revisions)
    paths = run("git", "diff-tree", "--stdin", "--root", "-m", "--no-commit-id", "--name-only",
                "--diff-filter=ACMRT", "-r", "-z", input=commits, capture=True)
    prohibited(split_paths(paths))
    require_secret_scan("git", f"--log-opts={log_options}", ".")


def static_scan():
    with tempfile.TemporaryDirectory(prefix="dev-kit-semgrep-") as directory:
        env = os.environ.copy()
        env.pop("SEMGREP_APP_TOKEN", None)
        env["SEMGREP_LOG_FILE"] = str(Path(directory) / "semgrep.log")
        env["SEMGREP_SETTINGS_FILE"] = str(Path(directory) / "settings.yml")
        ca_file = Path("/etc/ssl/cert.pem")
        if sys.platform == "darwin" and ca_file.is_file():
            env.setdefault("SSL_CERT_FILE", str(ca_file))
        result = subprocess.run(
            [tool("semgrep"), "scan", "--config", ".semgrep.yml", "--metrics=off",
             "--disable-version-check", "--strict", "--error", "--json", "."],
            cwd=ROOT, capture_output=True, env=env,
        )
    try:
        report = json.loads(result.stdout)
    except ValueError as exc:
        raise CheckError(f"Semgrep did not return a scan report (exit {result.returncode}).") from exc
    findings = report.get("results", [])
    for finding in findings:
        print(f"{ascii(finding['path'])}:{finding['start']['line']}: {finding['check_id']}")
    if result.returncode or findings or report.get("errors"):
        raise CheckError(f"Semgrep reported {len(findings)} finding(s) and {len(report.get('errors', []))} scan error(s).")
    print("Semgrep reported no findings.")


def missing(label, reason):
    print(f"{label} is not applicable: {reason}.", flush=True)


class Project:
    def __init__(self):
        manifest_path = ROOT / ".dev-kit" / "manifest.json"
        try:
            manifest = json.loads(manifest_path.read_text())
            self.profile = manifest["profile"]
            self.docker = manifest["docker"]
            self.database = manifest["database"]
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise CheckError(f"Cannot read project configuration from {manifest_path}.") from exc
        if (self.profile not in {"minimal", "backend", "frontend", "fullstack"}
                or type(self.docker) is not bool or self.database not in {"none", "postgres"}):
            raise CheckError("Invalid profile, docker, or database setting in .dev-kit/manifest.json.")
        self.backend = self.profile in {"backend", "fullstack"}
        self.frontend = self.profile in {"frontend", "fullstack"}
        self.browser = self.profile == "fullstack"
        if (self.docker and not (self.backend or self.frontend)
                or self.database == "postgres" and not (self.backend and self.docker)):
            raise CheckError("Invalid Docker and database combination in .dev-kit/manifest.json.")

    def app_checks(self, target, *, sides=None):
        backend = {
            "setup": ("sync", "--locked"),
            "build": ("build", "--no-sources"),
            "format": ("run", "--locked", "ruff", "format", "."),
            "format-check": ("run", "--locked", "ruff", "format", "--check", "."),
            "lint": ("run", "--locked", "ruff", "check", "."),
            "typecheck": ("run", "--locked", "mypy", "."),
            "test": ("run", "--locked", "pytest", "-m", "not integration"),
            "test-integration": ("run", "--locked", "pytest", "-m", "integration"),
            "dependencies": ("audit", "--locked"),
        }
        npm_tasks = {
            "setup": ("ci", "--no-audit"),
            "build": ("run", "build"),
            "typecheck": ("run", "typecheck"),
            "test": ("run", "test"),
        }
        frontend = {
            **npm_tasks,
            "format": ("run", "format"),
            "format-check": ("run", "format:check"),
            "lint": ("run", "lint"),
            "dependencies": ("audit",),
        }
        ran = False
        if sides is None and target in npm_tasks:
            run("npm", *npm_tasks[target])
            ran = True
        if self.backend and (sides is None or "backend" in sides):
            run("uv", *backend[target], cwd=ROOT / "backend")
            ran = True
        if self.frontend and target in frontend and (sides is None or "frontend" in sides):
            env = os.environ.copy()
            if self.browser and target == "build":
                env.setdefault("VITE_HEALTH_URL", "/api/health")
            run("npm", *frontend[target], cwd=ROOT / "frontend", env=env)
            ran = True
        if self.browser and target in {"setup", "dependencies"}:
            run("npm", *frontend[target], cwd=ROOT / "tests" / "e2e")
        if not ran:
            missing(target, "no matching application component")

    def compose(self, *tail, **options):
        args = ["docker", "compose", "-f", "compose.yaml"]
        if self.database == "postgres":
            args += ["-f", "compose.postgres.yaml"]
        return run(*args, *tail, **options)

    def containers(self):
        tool("trivy")
        self.compose("config", "--quiet")
        self.compose("build")
        images = self.compose("config", "--images", capture=True).decode().splitlines()
        if not images:
            raise CheckError("Compose returned no images for container scanning.")
        for image in sorted(set(images)):
            run("trivy", "image", "--scanners", "vuln", "--severity", "HIGH,CRITICAL", "--exit-code", "1", image)

    def dev(self):
        commands = []
        env = os.environ.copy()
        if self.backend:
            backend_port = port("BACKEND_PORT", "8000")
            commands.append(([tool("uv"), "run", "--locked", "uvicorn", "app.main:app", "--host",
                              "127.0.0.1", "--port", backend_port], ROOT / "backend"))
        if self.frontend:
            frontend_port = port("FRONTEND_PORT", "5173")
            commands.append(([tool("npm"), "run", "dev", "--", "--port", frontend_port],
                             ROOT / "frontend"))
            if self.browser:
                env.setdefault("VITE_API_PROXY", f"http://127.0.0.1:{backend_port}")
        if not commands:
            return missing("dev", "minimal has no development server")
        processes = []
        previous = signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
        try:
            for command, cwd in commands:
                processes.append(subprocess.Popen(command, cwd=cwd, start_new_session=True, env=env))
            while all(process.poll() is None for process in processes):
                time.sleep(0.2)
            for process in processes:
                if process.returncode:
                    raise CheckError(f"Development server stopped (exit {process.returncode}).")
        finally:
            for process in processes:
                stop_group(process)
            signal.signal(signal.SIGTERM, previous)

    def execute(self, target, *, outbound=False):
        print(f"==> {target}", flush=True)
        if target in {*VERIFY, "setup", "build", "format", "test-integration", "dependencies"}:
            return self.app_checks(target)
        if target in {"lint-backend", "lint-frontend"}:
            return self.app_checks("lint", sides={target.removeprefix("lint-")})
        if target in {"verify", "verify-staged"}:
            prohibited(split_paths(git("ls-files", "-z")))
            if target == "verify-staged":
                require_secret_scan("git", "--staged", ".")
                staged = split_paths(git("diff", "--cached", "--name-only", "-z"))
                dirty = split_paths(git("diff", "--name-only", "-z"))
                if staged & dirty:
                    raise CheckError("Files have both staged and unstaged edits. Make the checked files match the index before committing.")
                diff_check(staged=True)
                sides = {name.split("/", 1)[0] for name in staged}
                return self.app_checks("lint", sides=sides)
            diff_check()
            diff_check(staged=True)
            failures = []
            for check in VERIFY:
                try:
                    self.execute(check)
                except CheckError as exc:
                    failures.append(f"{check}: {exc}")
            if failures:
                raise CheckError("\n".join(failures))
        elif target == "secrets":
            prohibited(split_paths(git("ls-files", "-z")))
            if not outbound and git("rev-list", "--all", "--max-count=1").strip():
                scan_history("--all")
            scan_workspace()
        elif target == "static":
            static_scan()
        elif target == "security":
            for check in ("secrets", "static", "dependencies", "containers"):
                self.execute(check, outbound=outbound)
        elif target == "submission":
            for check in ("verify", "build", "test-integration", "test-e2e", "security"):
                self.execute(check, outbound=outbound)
        elif target in {"browser-setup", "test-e2e"}:
            if self.browser:
                args = ("exec", "--", "playwright", "install", "chromium") if target == "browser-setup" else ("test",)
                if not (ROOT / "tests" / "e2e" / "node_modules" / ".bin" / "playwright").is_file():
                    raise CheckError("Playwright is missing. Run make setup first.")
                if target == "browser-setup" and os.environ.get("DEV_KIT_BROWSER_DEPS") == "1":
                    args += ("--with-deps",)
                run("npm", *args, cwd=ROOT / "tests" / "e2e")
            else:
                missing(target, "browser regression tests require the fullstack profile")
        elif target.startswith("docker-") or target == "containers":
            if not self.docker:
                return missing(target, "Docker is disabled")
            commands = {"docker-config": ("config", "--quiet"), "docker-build": ("build",),
                        "docker-up": ("up", "--detach", "--build", "--wait"), "docker-down": ("down",)}
            if target == "containers":
                self.containers()
            else:
                self.compose(*commands[target])
        elif target == "dev":
            self.dev()
        elif target == "clean":
            tracked = split_paths(git("ls-files", "-z"))
            paths = ("backend/dist", "backend/.mypy_cache", "backend/.pytest_cache", "backend/.ruff_cache",
                     "frontend/dist", "frontend/coverage", "frontend/node_modules/.vite")
            for path in paths:
                destination = ROOT / path
                if any(name == path or name.startswith(path + "/") for name in tracked):
                    raise CheckError(f"Refusing to remove tracked files under {path}.")
                if destination.is_symlink() or destination.resolve() != destination:
                    raise CheckError(f"Refusing to clean through a symlink at {path}.")
                if destination.is_dir():
                    shutil.rmtree(destination)
        else:
            raise CheckError(f"Unknown check: {target}.")


def stop_group(process):
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def port(name, default):
    value = os.environ.get(name, default)
    if not re.fullmatch(r"[0-9]{1,5}", value) or not 1 <= int(value) <= 65535:
        raise CheckError(f"{name} must be a TCP port between 1 and 65535.")
    return value


def diff_check(*, staged=False):
    command = ["diff", "--no-ext-diff", "--check"]
    if staged:
        command.append("--cached")
    try:
        git(*command)
    except CheckError as exc:
        raise CheckError(f"Git whitespace check failed. Run `git {' '.join(command)}` locally for details.") from exc


def hooks():
    previous = subprocess.run([tool("git"), "config", "--get", "core.hooksPath"], cwd=ROOT, capture_output=True)
    if previous.returncode not in {0, 1}:
        raise CheckError("Cannot inspect git core.hooksPath.")
    if previous.stdout.strip() not in {b"", b".githooks"}:
        raise CheckError("An existing core.hooksPath is configured. Chain the dev-kit hooks explicitly.")
    legacy = git("rev-parse", "--git-path", "hooks").decode().strip()
    for name in ("pre-commit", "pre-push"):
        if (ROOT / legacy / name).exists() and not previous.stdout.strip():
            raise CheckError("Existing Git hooks detected. Chain the dev-kit hooks explicitly.")
    run("git", "config", "--local", "core.hooksPath", ".githooks")
    print("Installed repository-local .githooks.")


def pre_push():
    tips = set()
    ranges = set()
    for line in sys.stdin:
        fields = line.split()
        if len(fields) != 4:
            raise CheckError("Malformed Git pre-push input.")
        _, local, _, remote = fields
        if not REF_OID.fullmatch(local) or not REF_OID.fullmatch(remote):
            raise CheckError("Malformed object ID in Git pre-push input.")
        if set(local) == {"0"}:
            continue
        tip = git("rev-parse", "--verify", f"{local}^{{commit}}").decode().strip()
        if set(remote) == {"0"}:
            revision = tip
        else:
            existing = subprocess.run([tool("git"), "rev-parse", "--verify", f"{remote}^{{commit}}"],
                                      cwd=ROOT, capture_output=True)
            revision = f"{existing.stdout.decode().strip()}..{tip}" if existing.returncode == 0 else tip
        ranges.add(revision)
        tips.add(tip)
    for revision in sorted(ranges):
        scan_history(revision)
    if not tips:
        return
    head = git("rev-parse", "HEAD").decode().strip()
    clean = not git("status", "--porcelain", "--untracked-files=normal")
    for tip in sorted(tips):
        if tip == head and clean:
            Project().execute("submission", outbound=True)
            continue
        with tempfile.TemporaryDirectory(prefix="dev-kit-push-") as directory:
            checkout = Path(directory) / "checkout"
            env = fresh_git_env()
            run("git", "-c", "core.hooksPath=/dev/null", "clone", "--quiet", "--shared", "--no-checkout",
                str(ROOT), str(checkout), env=env)
            run("git", "-c", "core.hooksPath=/dev/null", "checkout", "--quiet", "--detach", tip, cwd=checkout, env=env)
            for check in ("setup", "browser-setup", "submission"):
                result = subprocess.run([sys.executable, "scripts/dev_checks.py", check, "--outbound"],
                                        cwd=checkout, env=env, stdin=subprocess.DEVNULL)
                if result.returncode:
                    raise CheckError(f"{check} failed for outbound commit {tip[:12]}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target")
    parser.add_argument("--outbound", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        if args.target == "hooks":
            hooks()
        elif args.target == "pre-push":
            pre_push()
        else:
            Project().execute(args.target, outbound=args.outbound)
    except (CheckError, OSError, subprocess.SubprocessError) as exc:
        print(f"dev-kit: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
