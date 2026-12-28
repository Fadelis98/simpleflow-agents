#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"

JSON_MODE=0
DRY_RUN=0
REQUIRE_CLEAN=0

usage() {
  cat <<'EOF'
Usage: ./scripts/verify.sh [--json] [--dry-run] [--require-clean] [--help]

Unified verification gate for SimpleFlow:
  1. Offline pinned toolchain check (.nvmrc vs node -v, package.json packageManager vs pnpm -v)
  2. Architecture linter self-test & repo lint (scripts/lint-arch.sh)
  3. Markdown governance & relative link integrity check
  4. TypeScript workspace build / typecheck / unit tests (auto-armed once packages exist)
  5. Phase 1 CLI verification lever hook (auto-armed in S1-CORE)
  6. Git hygiene check (warns on >=15 uncommitted/untracked changes; fails on any dirty file with --require-clean)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --json) JSON_MODE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --require-clean) REQUIRE_CLEAN=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "[VERIFY][ERROR] Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ "$DRY_RUN" -eq 1 ]]; then
  if [[ "$JSON_MODE" -eq 1 ]]; then
    python3 -c 'import json; print(json.dumps({"ok": True, "dry_run": True, "stages": ["toolchain", "lint-arch-self-test", "lint-arch", "docs-governance", "ts-workspaces", "cli-lever", "git_hygiene"]}, indent=2))'
  else
    echo "[VERIFY][DRY-RUN] Stages: toolchain -> lint-arch-self-test -> lint-arch -> docs-governance -> ts-workspaces -> cli-lever -> git_hygiene"
  fi
  exit 0
fi

python3 - "$ROOT" "$JSON_MODE" "$REQUIRE_CLEAN" <<'PY'
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(sys.argv[1])
json_mode = sys.argv[2] == "1"
require_clean = sys.argv[3] == "1"

results = []
overall_ok = True
isolated_sf_home = tempfile.TemporaryDirectory(prefix="simpleflow-verify-home-")
stage_env = {**os.environ, "SIMPLEFLOW_HOME": isolated_sf_home.name}


def run_stage(name: str, cmd: list[str], cwd: Path = root) -> bool:
    global overall_ok
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=stage_env)
    ok = proc.returncode == 0
    if not ok:
        overall_ok = False
    results.append({
        "stage": name,
        "status": "pass" if ok else "fail",
        "exit_code": proc.returncode,
        "stdout": proc.stdout.strip()[-2000:],
        "stderr": proc.stderr.strip()[-2000:],
    })
    return ok


# 1. Offline pinned Node + pnpm toolchain check
expected_node = (root / ".nvmrc").read_text(encoding="utf-8").strip()
pkg_json = json.loads((root / "package.json").read_text(encoding="utf-8"))
pkg_mgr = pkg_json.get("packageManager", "")
expected_pnpm = pkg_mgr.split("@", 1)[1] if pkg_mgr.startswith("pnpm@") else ""

node_proc = subprocess.run(["node", "-v"], capture_output=True, text=True)
actual_node = node_proc.stdout.strip().lstrip("v")
pnpm_proc = subprocess.run(["pnpm", "-v"], capture_output=True, text=True)
actual_pnpm = pnpm_proc.stdout.strip()

tc_errors = []
if node_proc.returncode != 0 or actual_node != expected_node:
    tc_errors.append(f"Expected Node v{expected_node}, got '{actual_node or 'missing'}'")
if expected_pnpm and (pnpm_proc.returncode != 0 or actual_pnpm != expected_pnpm):
    tc_errors.append(f"Expected pnpm {expected_pnpm}, got '{actual_pnpm or 'missing'}'")

if not tc_errors:
    results.append({
        "stage": "toolchain",
        "status": "pass",
        "node": actual_node,
        "pnpm": actual_pnpm,
        "pinned_node": expected_node,
        "pinned_pnpm": expected_pnpm,
    })
else:
    overall_ok = False
    results.append({
        "stage": "toolchain",
        "status": "fail",
        "node": actual_node or "missing",
        "pnpm": actual_pnpm or "missing",
        "stderr": "; ".join(tc_errors),
    })

# 2. Linter self-test & repo arch lint
run_stage("lint-arch-self-test", [str(root / "scripts/lint-arch.sh"), "--self-test"])
run_stage("lint-arch", [str(root / "scripts/lint-arch.sh"), "--json"])

# 3. Docs governance: markdown local links & required governance docs
doc_errors = []
md_files = (
    [
        root / "README.md",
        root / "README.zh-CN.md",
        root / "AGENTS.md",
        root / "CONTRIBUTING.md",
        root / "SECURITY.md",
        root / "CHANGELOG.md",
    ]
    + sorted((root / "docs").rglob("*.md"))
    + (sorted((root / "skills").rglob("*.md")) if (root / "skills").exists() else [])
    + (sorted((root / "examples").rglob("*.md")) if (root / "examples").exists() else [])
)
link_re = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
inline_code_re = re.compile(r"`[^`]*`")
for mf in md_files:
    if not mf.exists():
        continue
    in_fence = False
    for line_no, raw_line in enumerate(mf.read_text(encoding="utf-8").splitlines(), start=1):
        stripped = raw_line.lstrip()
        if stripped.startswith(("```", "~~~")):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        cleaned = inline_code_re.sub("", raw_line)
        for target in link_re.findall(cleaned):
            if target.startswith(("http://", "https://", "mailto:", "#", "file://")):
                continue
            clean = target.split("#", 1)[0].strip()
            if not clean:
                continue
            resolved = (mf.parent / clean).resolve()
            if not resolved.exists():
                doc_errors.append(f"Broken link in {mf.relative_to(root).as_posix()}:{line_no} -> {target}")

for req_doc in ("docs/CONTROL.md", "docs/EVIDENCE_LOG.md", "docs/PRINCIPLES.md", "docs/adr/README.md"):
    if not (root / req_doc).exists():
        doc_errors.append(f"Missing required governance document: {req_doc}")

control_path = root / "docs/CONTROL.md"
if control_path.exists():
    ctrl_text = control_path.read_text(encoding="utf-8")
    if "HUMAN_GATE:" not in ctrl_text:
        doc_errors.append("docs/CONTROL.md must declare at least one typed HUMAN_GATE")

if doc_errors:
    overall_ok = False
    results.append({"stage": "docs-governance", "status": "fail", "errors": doc_errors})
else:
    results.append({"stage": "docs-governance", "status": "pass", "files_checked": len(md_files)})

# 4. Auto-armed TypeScript workspaces (build / typecheck / test)
pkg_manifests = sorted((root / "packages").glob("*/package.json")) if (root / "packages").exists() else []
if not pkg_manifests:
    results.append({"stage": "ts-workspaces", "status": "skipped", "reason": "Day 0: no packages scaffolded yet"})
else:
    if (root / "node_modules").exists():
        run_stage("ts-build", ["pnpm", "-r", "run", "build"])
        run_stage("ts-typecheck", ["pnpm", "-r", "run", "typecheck"])
        run_stage("ts-test", ["pnpm", "-r", "run", "test"])
    else:
        overall_ok = False
        results.append({
            "stage": "ts-workspaces",
            "status": "fail",
            "stderr": "packages/* exist but node_modules is missing; run `pnpm install`.",
        })

# 5. [LEVER_HOOK] Phase 1 verification CLI slot (auto-armed in S1-CORE)
cli_dist = root / "packages/cli/dist/index.js"
if cli_dist.exists():
    run_stage("cli-lever-validate", ["node", str(cli_dist), "validate", "--json"])
    run_stage("cli-lever-golden", ["node", str(cli_dist), "verify-golden", "--json"])
else:
    results.append({"stage": "cli-lever", "status": "skipped", "reason": "Pending S1-CORE CLI build"})

# 6. Git hygiene check
gproc = subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True)
if gproc.returncode != 0:
    git_status = "pass"
    git_detail = {"status": "NOT_A_GIT_REPO"}
else:
    staged = 0
    unstaged = 0
    untracked = 0
    lines = [line for line in gproc.stdout.splitlines() if line]
    for line in lines:
        if line.startswith("?? "):
            untracked += 1
        else:
            if len(line) >= 1 and line[0] != " ":
                staged += 1
            if len(line) >= 2 and line[1] != " ":
                unstaged += 1
    total_dirty = len(lines)
    uncommitted_drift = unstaged + untracked
    git_detail = {
        "staged": staged,
        "unstaged": unstaged,
        "untracked": untracked,
        "total_dirty": total_dirty,
        "require_clean": require_clean,
    }
    if require_clean and total_dirty > 0:
        git_status = "fail"
        overall_ok = False
        git_detail["stderr"] = (
            f"Working tree is dirty ({total_dirty} changes: {staged} staged, "
            f"{unstaged} unstaged, {untracked} untracked). Commit completed atomic slices before crossing a Gate."
        )
    else:
        git_status = "pass"
        if uncommitted_drift >= 15:
            git_detail["warning"] = f"{uncommitted_drift} unstaged/untracked changes accumulated; commit completed slices."

results.append({"stage": "git_hygiene", "status": git_status, **git_detail})

if json_mode:
    print(json.dumps({"ok": overall_ok, "stages": results}, indent=2))
else:
    for r in results:
        tag = r["status"].upper()
        extra = f" ({r.get('reason') or r.get('node') or ''})" if (r.get("reason") or r.get("node")) else ""
        print(f"[VERIFY][{tag}] {r['stage']}{extra}")
        if r.get("warning"):
            print(f"  [WARN] {r['warning']}")
        if r["status"] == "fail":
            if r.get("stderr"):
                print(f"  stderr: {r['stderr']}")
            if r.get("errors"):
                for e in r["errors"]:
                    print(f"  error: {e}")
    print(f"[VERIFY][{'PASS' if overall_ok else 'FAIL'}]")

sys.exit(0 if overall_ok else 1)
PY
