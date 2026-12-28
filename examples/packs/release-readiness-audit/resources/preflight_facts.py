#!/usr/bin/env python3
"""Deterministic repository preflight fact extractor for release-readiness-audit.

Python 3 standard library only (zero external dependencies).
Extracts repository inventory, release artifact presence, and size statistics
as a JSON object (`schema=JsonObject`) for downstream blind audit agents.
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import stat
import sys
from pathlib import Path

SKIP_DIRS = {
    ".git",
    "node_modules",
    "dist",
    "dist-release",
    "build",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".simpleflow",
    ".next",
    ".cache",
}

MANIFEST_NAMES = {
    "package.json",
    "pyproject.toml",
    "setup.py",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "Makefile",
    "CMakeLists.txt",
}


def _safe_rel(path: Path, root: Path) -> str:
    try:
        rel = path.relative_to(root).as_posix()
        return rel if rel else "."
    except ValueError:
        return str(path)


def collect_facts(target: Path) -> dict[str, object]:
    if not target.exists() or not target.is_dir():
        raise FileNotFoundError(f"Target directory does not exist or is not a directory: {target}")

    # Fail closed if the target root directory itself is unreadable.
    raw_top_entries = list(target.iterdir())
    top_level_entries = sorted(p.name for p in raw_top_entries if p.name not in {".git", ".simpleflow"})

    file_count = 0
    total_bytes = 0
    ext_counts: collections.Counter[str] = collections.Counter()
    file_sizes: list[tuple[int, str]] = []
    skipped_paths: list[dict[str, str]] = []

    readme_files: list[str] = []
    license_files: list[str] = []
    changelog_files: list[str] = []
    contributing_files: list[str] = []
    security_files: list[str] = []
    test_files: list[str] = []
    ci_files: list[str] = []
    manifest_files: list[str] = []

    def on_walk_error(exc: OSError) -> None:
        raw_path = Path(exc.filename) if exc.filename else target
        skipped_paths.append(
            {
                "path": _safe_rel(raw_path, target),
                "reason": exc.strerror or str(exc),
            }
        )

    for dirpath, dirnames, filenames in os.walk(target, onerror=on_walk_error, followlinks=False):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        rel_dir = Path(dirpath).relative_to(target)
        rel_dir_parts = rel_dir.parts

        for fname in sorted(filenames):
            full_path = Path(dirpath) / fname
            rel_path = (rel_dir / fname).as_posix() if rel_dir_parts else fname
            try:
                st = full_path.stat()
            except OSError as exc:
                skipped_paths.append(
                    {
                        "path": rel_path,
                        "reason": exc.strerror or str(exc),
                    }
                )
                continue

            if not stat.S_ISREG(st.st_mode):
                continue

            size = st.st_size
            file_count += 1
            total_bytes += size
            ext = full_path.suffix.lower() or "<no-ext>"
            ext_counts[ext] += 1
            file_sizes.append((size, rel_path))

            lower_name = fname.lower()
            is_top_level = len(rel_dir_parts) == 0

            if is_top_level and lower_name.startswith("readme"):
                readme_files.append(rel_path)
            if is_top_level and (lower_name.startswith("license") or lower_name.startswith("copying")):
                license_files.append(rel_path)
            if is_top_level and lower_name.startswith("changelog"):
                changelog_files.append(rel_path)
            if is_top_level and lower_name.startswith("contributing"):
                contributing_files.append(rel_path)
            if is_top_level and lower_name.startswith("security"):
                security_files.append(rel_path)
            if fname in MANIFEST_NAMES and len(rel_dir_parts) <= 2:
                manifest_files.append(rel_path)

            if (
                any(part.lower() in {"test", "tests", "__tests__", "spec", "specs"} for part in rel_dir_parts)
                or ".test." in lower_name
                or ".spec." in lower_name
                or lower_name.startswith("test_")
                or lower_name.endswith("_test.go")
                or lower_name.endswith("_test.py")
            ):
                test_files.append(rel_path)

            if (
                (len(rel_dir_parts) >= 2 and rel_dir_parts[0] == ".github" and rel_dir_parts[1] == "workflows")
                or rel_path in {".gitlab-ci.yml", ".circleci/config.yml", "Jenkinsfile"}
            ):
                ci_files.append(rel_path)

    file_sizes.sort(key=lambda item: (-item[0], item[1]))
    largest_files = [{"path": rel, "bytes": size} for size, rel in file_sizes[:5]]
    skipped_paths.sort(key=lambda item: (item["path"], item["reason"]))

    return {
        "ok": True,
        "partial": len(skipped_paths) > 0,
        "skippedPaths": skipped_paths,
        "targetName": target.name,
        "fileCount": file_count,
        "totalBytes": total_bytes,
        "topLevelEntries": top_level_entries[:40],
        "extensionCounts": dict(ext_counts.most_common(15)),
        "largestFiles": largest_files,
        "git": {
            "isGitRepo": (target / ".git").exists(),
            "hasGitignore": (target / ".gitignore").is_file(),
        },
        "artifacts": {
            "hasReadme": len(readme_files) > 0,
            "readmeFiles": readme_files,
            "hasLicense": len(license_files) > 0,
            "licenseFiles": license_files,
            "hasChangelog": len(changelog_files) > 0,
            "changelogFiles": changelog_files,
            "hasContributing": len(contributing_files) > 0,
            "hasSecurityPolicy": len(security_files) > 0,
            "hasTests": len(test_files) > 0,
            "testFileCount": len(test_files),
            "sampleTestFiles": test_files[:10],
            "hasCi": len(ci_files) > 0,
            "ciFiles": ci_files,
            "packageManifests": manifest_files[:20],
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract deterministic repository preflight facts.")
    parser.add_argument(
        "--target",
        default=os.environ.get("SIMPLEFLOW_CWD") or os.getcwd(),
        help="Target repository directory (defaults to SIMPLEFLOW_CWD or current directory).",
    )
    args = parser.parse_args()

    target = Path(args.target).resolve()
    try:
        facts = collect_facts(target)
    except Exception as exc:
        # Write failure diagnostics to stderr only (keep stdout empty) so check nodes with
        # schema=JsonObject fail closed and abort the run with a non-zero exit code.
        err_payload = {"ok": False, "error": str(exc)}
        print(json.dumps(err_payload, indent=2), file=sys.stderr)
        return 1

    step_dir = os.environ.get("SIMPLEFLOW_STEP_DIR")
    if step_dir:
        out_dir = Path(step_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "report.json").write_text(json.dumps(facts, indent=2) + "\n", encoding="utf-8")

    print(json.dumps(facts, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
