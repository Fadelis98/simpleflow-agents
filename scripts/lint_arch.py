#!/usr/bin/env python3
"""SimpleFlow AI-native architecture linter (`scripts/lint_arch.py`).

Enforces Day 0 and domain invariants with fixed 4-line actionable diagnostics,
`--json` machine-readable output, and `--self-test` proving every rule fires.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sys
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

ALL_RULES = [
    "DOC001",
    "DOC002",
    "CMT001",
    "FILE001",
    "DEP001",
    "DEP002",
    "SEC001",
    "GIT001",
]
SKIP_DIRS = {".git", "target", "node_modules", "dist", "build", ".venv", "__pycache__", ".simpleflow"}
SOURCE_EXTS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py"}

AGENTS_WARN_LINES = 120
AGENTS_ERROR_LINES = 160
FILE_WARN_LINES = 500
FILE_ERROR_LINES = 800

ALLOWED_PACKAGE_DEPS: dict[str, set[str]] = {
    "core": set(),
    "cli": {"core"},
    "server": {"core"},
    "web": {"core"},
}
PROVIDER_SHARED_MODULES = {"types", "base", "registry", "index"}

RE_CRUTCH = re.compile(
    r"(?:(?://|#)\s*(?:do not remove|don't remove|hack\b|workaround\b|temporary fix\b)|@ts-ignore|@ts-nocheck|eslint-disable)",
    re.IGNORECASE,
)
RE_ALLOW = re.compile(r"lint-allow:([A-Z0-9,]+)(.*)")
RE_KV = re.compile(r'(reason|expires|approved-by)=([^\s;]+|"[^"]+")')
RE_IMPORT = re.compile(
    r"""(?:import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?|export\s+(?:type\s+)?[\s\S]*?\s+from\s+|require\s*\(\s*)['"]([^'"]+)['"]"""
)
RE_EVAL = re.compile(r"\b(?:eval\s*\(|new\s+Function\s*\()")
RE_GITHUB = re.compile(
    r"""(?:@octokit/|api\.github\.com|\bexec(?:File|Sync)?\s*\(\s*['"]gh\b|\bspawn(?:Sync)?\s*\(\s*['"]gh\b)""",
    re.IGNORECASE,
)


@dataclass
class Finding:
    severity: str
    rule_id: str
    path: str
    line: int
    why: str
    fix: str
    ref: str

    def format_human(self) -> str:
        loc = f"{self.path}:{self.line}" if self.line > 0 else self.path
        return (
            f"[ARCH][{self.severity}] {self.rule_id} {loc}\n"
            f"  Why: {self.why}\n"
            f"  Fix: {self.fix}\n"
            f"  Ref: {self.ref}"
        )


def iter_files(root: Path) -> Iterable[Path]:
    for dp, dns, fns in os.walk(root):
        dns[:] = sorted(d for d in dns if d not in SKIP_DIRS)
        for fn in sorted(fns):
            yield Path(dp) / fn


def parse_allow(line: str, rel: str, ln: int, today: datetime.date, out: list[Finding]) -> set[str]:
    m = RE_ALLOW.search(line)
    if not m:
        return set()
    rules = {r.strip() for r in m.group(1).split(",") if r.strip()}
    kvs = {k: v.strip('"') for k, v in RE_KV.findall(m.group(2))}
    missing = [k for k in ("reason", "expires", "approved-by") if k not in kvs]
    if missing:
        out.append(
            Finding(
                "ERROR",
                "DOC002",
                rel,
                ln,
                f"lint-allow missing required field(s): {', '.join(missing)}.",
                'Use `lint-allow:<RULE> reason="..." expires=YYYY-MM-DD approved-by=<handle>`.',
                "AGENTS.md (DOC002)",
            )
        )
        return set()
    try:
        exp = datetime.date.fromisoformat(kvs["expires"])
    except ValueError:
        out.append(
            Finding(
                "ERROR",
                "DOC002",
                rel,
                ln,
                f"Invalid lint-allow expiry `{kvs['expires']}`.",
                "Use ISO format `expires=YYYY-MM-DD`.",
                "AGENTS.md (DOC002)",
            )
        )
        return set()
    if exp < today:
        out.append(
            Finding(
                "ERROR",
                "DOC002",
                rel,
                ln,
                f"lint-allow expired on {exp.isoformat()}.",
                "Fix the underlying violation or renew with explicit human approval.",
                "AGENTS.md (DOC002)",
            )
        )
        return set()
    return rules


def check_package_deps(rel: str, lines: list[str], sup_map: dict[int, set[str]], out: list[Finding]) -> None:
    parts = rel.split("/")
    if len(parts) < 3 or parts[0] != "packages":
        return
    src_pkg = parts[1]
    if src_pkg not in ALLOWED_PACKAGE_DEPS:
        return
    allowed = ALLOWED_PACKAGE_DEPS[src_pkg]

    for i, line in enumerate(lines, 1):
        for spec in RE_IMPORT.findall(line):
            target_pkg: str | None = None
            if spec.startswith("@simpleflow/"):
                target_pkg = spec.split("/", 2)[1]
            elif spec.startswith("."):
                resolved = os.path.normpath(os.path.join(os.path.dirname(rel), spec)).replace("\\", "/")
                rparts = resolved.split("/")
                if len(rparts) >= 2 and rparts[0] == "packages" and rparts[1] != src_pkg:
                    target_pkg = rparts[1]

            if target_pkg and target_pkg != src_pkg and target_pkg not in allowed:
                if "DEP001" not in sup_map.get(i, set()):
                    allowed_str = ", ".join(sorted(allowed)) or "none"
                    out.append(
                        Finding(
                            "ERROR",
                            "DEP001",
                            rel,
                            i,
                            f"Package `packages/{src_pkg}` illegally imports `packages/{target_pkg}` via `{spec}`.",
                            f"Allowed workspace deps for `{src_pkg}`: [{allowed_str}]. Route shared types through `@simpleflow/core`.",
                            "docs/adr/0001-core-architecture.md (DEP001)",
                        )
                    )


def check_provider_isolation(rel: str, lines: list[str], sup_map: dict[int, set[str]], out: list[Finding]) -> None:
    parts = rel.split("/")
    # Expected layout: packages/core/src/providers/<provider_name>/... or <provider_name>.ts
    if len(parts) < 5 or parts[:4] != ["packages", "core", "src", "providers"]:
        return
    own_entry = parts[4].split(".")[0]
    if own_entry in PROVIDER_SHARED_MODULES:
        return

    for i, line in enumerate(lines, 1):
        for spec in RE_IMPORT.findall(line):
            if not spec.startswith("."):
                continue
            resolved = os.path.normpath(os.path.join(os.path.dirname(rel), spec)).replace("\\", "/")
            rparts = resolved.split("/")
            if len(rparts) >= 5 and rparts[:4] == ["packages", "core", "src", "providers"]:
                target_entry = rparts[4].split(".")[0]
                if target_entry != own_entry and target_entry not in PROVIDER_SHARED_MODULES:
                    if "DEP002" not in sup_map.get(i, set()):
                        out.append(
                            Finding(
                                "ERROR",
                                "DEP002",
                                rel,
                                i,
                                f"Provider `{own_entry}` imports sibling provider `{target_entry}` via `{spec}`.",
                                "Depend only on shared provider contracts (`providers/types.ts` or `providers/base.ts`).",
                                "docs/adr/0001-core-architecture.md (DEP002)",
                            )
                        )


def check_core_domain_rules(rel: str, lines: list[str], sup_map: dict[int, set[str]], out: list[Finding]) -> None:
    if not rel.startswith("packages/core/src/"):
        return
    for i, line in enumerate(lines, 1):
        if "SEC001" not in sup_map.get(i, set()) and RE_EVAL.search(line):
            out.append(
                Finding(
                    "ERROR",
                    "SEC001",
                    rel,
                    i,
                    "Dynamic code execution (`eval` or `new Function`) is forbidden in `packages/core`.",
                    "Use the safe AST/property expression evaluator in `packages/core/src/expr.ts`.",
                    "docs/adr/0001-core-architecture.md (SEC001)",
                )
            )
        if "GIT001" not in sup_map.get(i, set()) and RE_GITHUB.search(line):
            out.append(
                Finding(
                    "ERROR",
                    "GIT001",
                    rel,
                    i,
                    "GitHub CLI/API coupling detected inside `packages/core`.",
                    "Keep `SimpleFlow` core GitHub-free; move GitHub PR orchestration to an external CLI wrapper.",
                    "docs/adr/0001-core-architecture.md (GIT001)",
                )
            )


def run_lint(root: Path, today: datetime.date | None = None) -> list[Finding]:
    today = today or datetime.date.today()
    findings: list[Finding] = []
    for fpath in iter_files(root):
        rel = fpath.relative_to(root).as_posix()
        try:
            lines = fpath.read_text(encoding="utf-8").splitlines()
        except (UnicodeDecodeError, OSError):
            continue

        if rel == "AGENTS.md":
            n = len(lines)
            if n > AGENTS_ERROR_LINES:
                findings.append(
                    Finding(
                        "ERROR",
                        "DOC001",
                        rel,
                        n,
                        f"AGENTS.md has {n} lines (limit {AGENTS_ERROR_LINES}).",
                        "Promote prose rules into types or `scripts/lint_arch.py` and delete redundant text.",
                        "AGENTS.md (DOC001)",
                    )
                )
            elif n > AGENTS_WARN_LINES:
                findings.append(
                    Finding(
                        "WARN",
                        "DOC001",
                        rel,
                        n,
                        f"AGENTS.md has {n} lines (soft limit {AGENTS_WARN_LINES}).",
                        "Trim prose or convert repeated instructions into lint rules.",
                        "AGENTS.md (DOC001)",
                    )
                )

        sup_map: dict[int, set[str]] = {}
        if rel != "scripts/lint_arch.py":
            for i, line in enumerate(lines, 1):
                if "lint-allow:" in line:
                    allowed = parse_allow(line, rel, i, today, findings)
                    if allowed:
                        sup_map.setdefault(i, set()).update(allowed)
                        sup_map.setdefault(i + 1, set()).update(allowed)

        if fpath.suffix.lower() in SOURCE_EXTS and rel != "scripts/lint_arch.py":
            n = len(lines)
            if n > FILE_ERROR_LINES:
                findings.append(
                    Finding(
                        "ERROR",
                        "FILE001",
                        rel,
                        n,
                        f"Module has {n} lines (limit {FILE_ERROR_LINES}).",
                        f"Split `{rel}` into cohesive submodules.",
                        "AGENTS.md (FILE001)",
                    )
                )
            elif n > FILE_WARN_LINES:
                findings.append(
                    Finding(
                        "WARN",
                        "FILE001",
                        rel,
                        n,
                        f"Module has {n} lines (soft limit {FILE_WARN_LINES}).",
                        f"Consider splitting `{rel}` before reaching {FILE_ERROR_LINES} lines.",
                        "AGENTS.md (FILE001)",
                    )
                )
            for i, line in enumerate(lines, 1):
                if "CMT001" not in sup_map.get(i, set()) and RE_CRUTCH.search(line):
                    findings.append(
                        Finding(
                            "ERROR",
                            "CMT001",
                            rel,
                            i,
                            "Crutch comment or unapproved lint suppression detected.",
                            "Encode invariant as type/assert/test, or attach structured `lint-allow:CMT001`.",
                            "AGENTS.md (CMT001)",
                        )
                    )
            check_package_deps(rel, lines, sup_map, findings)
            check_provider_isolation(rel, lines, sup_map, findings)
            check_core_domain_rules(rel, lines, sup_map, findings)

    return findings


def run_self_test() -> int:
    today = datetime.date(2026, 11, 28)
    with tempfile.TemporaryDirectory(prefix="simpleflow-lint-selftest-") as tmp:
        root = Path(tmp)

        # 1. Clean fixture must produce zero findings
        (root / "AGENTS.md").write_text("# Clean Contract\n", encoding="utf-8")
        clean_provider = root / "packages/core/src/providers/claude.ts"
        clean_provider.parent.mkdir(parents=True, exist_ok=True)
        clean_provider.write_text('import type { Driver } from "./types.js";\nexport const d = 1;\n', encoding="utf-8")
        clean_cli = root / "packages/cli/src/index.ts"
        clean_cli.parent.mkdir(parents=True, exist_ok=True)
        clean_cli.write_text('import { d } from "@simpleflow/core";\nexport const x = d;\n', encoding="utf-8")

        clean_findings = run_lint(root, today=today)
        if clean_findings:
            print(f"SELF-TEST FAIL: clean fixture produced findings: {clean_findings}", file=sys.stderr)
            return 1

        # 2. Inject synthetic violations for every rule in ALL_RULES
        (root / "AGENTS.md").write_text("line\n" * (AGENTS_ERROR_LINES + 5), encoding="utf-8")  # DOC001
        (root / "expired.md").write_text(
            '# lint-allow:CMT001 reason="stale" expires=2025-01-01 approved-by=dev\n',
            encoding="utf-8",
        )  # DOC002

        bad_core = root / "packages/core/src/bad.ts"
        bad_core.write_text(
            '// do not remove hack\n'
            'import { srv } from "@simpleflow/server";\n'
            'const v = eval("1+1");\n'
            'const gh = spawn("gh", ["pr", "list"]);\n'
            + "export const n = 1;\n" * (FILE_ERROR_LINES + 2),
            encoding="utf-8",
        )  # CMT001, DEP001, SEC001, GIT001, FILE001

        bad_provider = root / "packages/core/src/providers/codex.ts"
        bad_provider.write_text('import { d } from "./claude.js";\nexport const c = d;\n', encoding="utf-8")  # DEP002

        found = {f.rule_id for f in run_lint(root, today=today) if f.severity == "ERROR"}
        missing = sorted(set(ALL_RULES) - found)
        if missing:
            print(f"SELF-TEST FAIL: rules did not fire: {missing}", file=sys.stderr)
            return 1

        print(json.dumps({"self_test": "PASS", "rules_verified": sorted(found)}, indent=2))
        return 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="lint-arch.sh")
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()

    findings = run_lint(args.root.resolve())
    errors = [f for f in findings if f.severity == "ERROR"]
    warns = [f for f in findings if f.severity == "WARN"]

    if args.json:
        print(
            json.dumps(
                {
                    "ok": not errors,
                    "error_count": len(errors),
                    "warn_count": len(warns),
                    "rules_checked": ALL_RULES,
                    "findings": [asdict(f) for f in findings],
                },
                indent=2,
            )
        )
    else:
        for f in findings:
            print(f.format_human() + "\n")
        print(f"[ARCH][{'PASS' if not errors else 'FAIL'}] {len(errors)} error(s), {len(warns)} warning(s).")
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
