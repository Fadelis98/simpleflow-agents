#!/usr/bin/env python3
"""Deterministic strict schema validator and report renderer for release-readiness-audit.

Python 3 standard library only (zero external dependencies).
Reads synthesized audit JSON and preflight facts from SimpleFlow run state,
enforces strict schema validation (fail-closed), and renders deterministic
`audit_report.json` and `audit_report.md` artifacts.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

VALID_VERDICTS = {"PASS", "MINOR_FIX", "NEEDS_HUMAN_TRADEOFF", "MAJOR_REWORK"}
VALID_SEVERITIES = {"blocker", "suggestion", "nit"}
FINDING_BUCKETS = ("actionable", "tradeoffs", "scopeRisks")


def _is_non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and len(value.strip()) > 0


def _fail_closed(errors: list[str]) -> int:
    # Write structured validation errors to stderr and keep stdout completely empty so
    # SimpleFlow check nodes with schema=JsonObject fail closed (run exits 1).
    err_out = {"ok": False, "validated": False, "errors": errors}
    print(json.dumps(err_out, indent=2), file=sys.stderr)
    return 1


def validate_synthesis(payload: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        return ["Synthesis output must be a JSON object."]

    verdict = payload.get("verdict")
    if verdict not in VALID_VERDICTS:
        errors.append(f"Field 'verdict' must be one of {sorted(VALID_VERDICTS)}, got {verdict!r}.")

    if not _is_non_empty_str(payload.get("summary")):
        errors.append("Field 'summary' must be a non-empty string.")

    for bucket in FINDING_BUCKETS:
        items = payload.get(bucket)
        if not isinstance(items, list):
            errors.append(f"Field '{bucket}' must be a JSON array.")
            continue
        for idx, item in enumerate(items):
            prefix = f"{bucket}[{idx}]"
            if not isinstance(item, dict):
                errors.append(f"{prefix} must be a JSON object.")
                continue
            for key in ("id", "title", "detail"):
                if not _is_non_empty_str(item.get(key)):
                    errors.append(f"{prefix}.{key} must be a non-empty string.")
            severity = item.get("severity")
            if severity not in VALID_SEVERITIES:
                errors.append(f"{prefix}.severity must be one of {sorted(VALID_SEVERITIES)}, got {severity!r}.")
            elif bucket == "actionable" and severity == "nit":
                errors.append(f"{prefix} violates zero-nit actionable policy (severity='nit' is forbidden in actionable).")
            sources = item.get("sources")
            if not isinstance(sources, list) or len(sources) == 0 or not all(_is_non_empty_str(s) for s in sources):
                errors.append(f"{prefix}.sources must be a non-empty array of strings.")

    noop_notes = payload.get("noopNotes")
    if not isinstance(noop_notes, list) or not all(_is_non_empty_str(n) for n in noop_notes):
        errors.append("Field 'noopNotes' must be an array of non-empty strings.")

    return errors


def extract_synth_payload(state: dict[str, Any], synth_step_id: str) -> Any:
    steps = state.get("steps")
    if not isinstance(steps, dict):
        raise ValueError("Run state is missing 'steps' map.")
    step = steps.get(synth_step_id)
    if not isinstance(step, dict):
        raise ValueError(f"Run state is missing required synthesis step '{synth_step_id}'.")
    if isinstance(step.get("data"), dict):
        return step["data"]
    output_text = step.get("outputText")
    if isinstance(output_text, str) and output_text.strip():
        return json.loads(output_text)
    raise ValueError(f"Step '{synth_step_id}' has neither structured 'data' nor parseable JSON 'outputText'.")


def format_findings_md(title: str, items: list[dict[str, Any]]) -> list[str]:
    lines = [f"## {title} ({len(items)})", ""]
    if not items:
        lines.append("_None._")
        lines.append("")
        return lines
    for item in items:
        sources = ", ".join(item["sources"])
        lines.append(f"- **[{item['id']}] ({item['severity']}) {item['title']}**")
        lines.append(f"  - Sources: `{sources}`")
        lines.append(f"  - Detail: {item['detail']}")
        conflict = item.get("conflictSummary")
        if _is_non_empty_str(conflict):
            lines.append(f"  - Conflict Summary: {conflict}")
    lines.append("")
    return lines


def render_markdown(report: dict[str, Any]) -> str:
    run_meta = report["run"]
    preflight = report.get("preflight") or {}
    artifacts = preflight.get("artifacts") if isinstance(preflight, dict) else {}
    if not isinstance(artifacts, dict):
        artifacts = {}
    counts = report["counts"]
    skipped = preflight.get("skippedPaths") if isinstance(preflight, dict) else []
    partial = bool(preflight.get("partial")) if isinstance(preflight, dict) else False

    lines: list[str] = [
        "# Release Readiness Audit Report",
        "",
        "| Field | Value |",
        "| :--- | :--- |",
        f"| Verdict | **{report['verdict']}** |",
        f"| Flow | `{run_meta.get('flowId', 'unknown')}` |",
        f"| Run ID | `{run_meta.get('runId', 'unknown')}` |",
        f"| Target | `{preflight.get('targetName', 'unknown')}` |",
        f"| Findings | {counts['actionable']} actionable / {counts['tradeoffs']} tradeoffs / {counts['scopeRisks']} scope risks / {counts['noopNotes']} no-op |",
        "",
        "## Executive Summary",
        "",
        report["summary"],
        "",
        "## Deterministic Preflight Facts",
        "",
        "| Check | Value |",
        "| :--- | :--- |",
        f"| Files Scanned | {preflight.get('fileCount', 'n/a')} ({preflight.get('totalBytes', 'n/a')} bytes) |",
        f"| Scan Completeness | {'partial (' + str(len(skipped)) + ' skipped path(s))' if partial else 'complete'} |",
        f"| README | {'yes' if artifacts.get('hasReadme') else 'no'} |",
        f"| LICENSE | {'yes' if artifacts.get('hasLicense') else 'no'} |",
        f"| CHANGELOG | {'yes' if artifacts.get('hasChangelog') else 'no'} |",
        f"| Tests | {'yes' if artifacts.get('hasTests') else 'no'} ({artifacts.get('testFileCount', 0)} file(s)) |",
        f"| CI Workflows | {'yes' if artifacts.get('hasCi') else 'no'} |",
        "",
    ]

    lines.extend(format_findings_md("Actionable", report["actionable"]))
    lines.extend(format_findings_md("Tradeoffs", report["tradeoffs"]))
    lines.extend(format_findings_md("Scope Risks", report["scopeRisks"]))

    noop_notes = report["noopNotes"]
    lines.append(f"## No-Op Notes ({len(noop_notes)})")
    lines.append("")
    if not noop_notes:
        lines.append("_None._")
    else:
        for note in noop_notes:
            lines.append(f"- {note}")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate synthesized audit JSON and render deterministic reports.")
    parser.add_argument(
        "--state-json",
        default=None,
        help="Path to SimpleFlow run state.json (defaults to $SIMPLEFLOW_RUN_DIR/state.json).",
    )
    parser.add_argument(
        "--out-dir",
        default=None,
        help="Directory for rendered audit_report.json and audit_report.md (defaults to $SIMPLEFLOW_STEP_DIR).",
    )
    parser.add_argument("--synth-step", default="synth", help="Synthesis step id (default: synth).")
    parser.add_argument("--preflight-step", default="preflight_facts", help="Preflight step id (default: preflight_facts).")
    args = parser.parse_args()

    state_path_raw = args.state_json or (
        str(Path(os.environ["SIMPLEFLOW_RUN_DIR"]) / "state.json")
        if os.environ.get("SIMPLEFLOW_RUN_DIR")
        else None
    )
    if not state_path_raw:
        return _fail_closed(["Missing --state-json or SIMPLEFLOW_RUN_DIR."])

    try:
        state = json.loads(Path(state_path_raw).read_text(encoding="utf-8"))
        synth_payload = extract_synth_payload(state, args.synth_step)
    except Exception as exc:
        return _fail_closed([str(exc)])

    errors = validate_synthesis(synth_payload)
    if errors:
        return _fail_closed(errors)

    out_dir_raw = args.out_dir or os.environ.get("SIMPLEFLOW_STEP_DIR") or os.getcwd()
    out_dir = Path(out_dir_raw).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    steps = state.get("steps", {})
    preflight_step = steps.get(args.preflight_step) if isinstance(steps, dict) else None
    preflight_data = preflight_step.get("data") if isinstance(preflight_step, dict) else None

    counts = {
        "actionable": len(synth_payload["actionable"]),
        "tradeoffs": len(synth_payload["tradeoffs"]),
        "scopeRisks": len(synth_payload["scopeRisks"]),
        "noopNotes": len(synth_payload["noopNotes"]),
    }

    report: dict[str, Any] = {
        "schemaVersion": "1.0",
        "validated": True,
        "run": {
            "runId": state.get("runId"),
            "flowId": state.get("flowId"),
            "task": (state.get("input") or {}).get("task") if isinstance(state.get("input"), dict) else None,
        },
        "preflight": preflight_data if isinstance(preflight_data, dict) else {},
        "verdict": synth_payload["verdict"],
        "summary": synth_payload["summary"],
        "counts": counts,
        "actionable": synth_payload["actionable"],
        "tradeoffs": synth_payload["tradeoffs"],
        "scopeRisks": synth_payload["scopeRisks"],
        "noopNotes": synth_payload["noopNotes"],
    }

    json_report_path = out_dir / "audit_report.json"
    md_report_path = out_dir / "audit_report.md"
    json_report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    md_report_path.write_text(render_markdown(report), encoding="utf-8")

    summary_payload = {
        "ok": True,
        "validated": True,
        "verdict": report["verdict"],
        "counts": counts,
        "jsonReportPath": str(json_report_path),
        "markdownReportPath": str(md_report_path),
    }

    step_dir = os.environ.get("SIMPLEFLOW_STEP_DIR")
    if step_dir:
        step_dir_path = Path(step_dir).resolve()
        step_dir_path.mkdir(parents=True, exist_ok=True)
        (step_dir_path / "report.json").write_text(json.dumps(summary_payload, indent=2) + "\n", encoding="utf-8")

    print(json.dumps(summary_payload, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
