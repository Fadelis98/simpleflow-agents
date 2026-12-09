# ADR 0009: Remove `probe` Node Kind and Converge to 4 Orthogonal Node Kinds

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-12-08
- **Status**: Accepted

## Context

`probe` ("Self-Probe") was originally introduced as a specialized `agent` variant with `mode=resume`, `access=readonly`, and an `allow_noop` / `NO_OP:` prefix-parsing special case. After `ADR 0005` introduced orthogonal node `access` (`none | readonly | write`) and `ADR 0008` introduced deterministic `check` nodes (`cmd=[...]`), `probe` became redundant: read-only LLM inspections are expressed directly with `agent readonly [mode=resume from=...]`, and deterministic sanity checks belong in `check`. Maintaining `probe` added special-case branches across contracts, DSL, engine, every provider driver, SDK, CLI, Web Studio, and presets without orthogonal capability.

## Decision

1. **Converge `FlowNodeKindSchema` to 4 Orthogonal First-Class Node Kinds**:
   - `agent`: general LLM session composing `access=write|readonly|none`, `mode=fresh|resume|fork`, `from=[...]`, `lenses`, and `output_schema`.
   - `synthesize`: multi-review aggregation producing structured `SynthesizeResult` verdicts (`default access=none`).
   - `check`: deterministic local script / test / lint gate (`shell: false`, `ok`/`exitCode`/`data`).
   - `gate`: human decision gate (`WAITING_HUMAN`, exit code `20`).
2. **Hard Removal (No Deprecated Parser Fallback or Migration Shim)**:
   - Remove `"probe"` from `FlowNodeKindSchema`, DSL parser/formatter/validator (`parseFlowScript` rejects `node <id> probe ...` explicitly listing `agent|synthesize|gate|check`), JSON flow contracts (`FlowNodeSchema.strict()` rejects `allow_noop`), engine executors (`executeAgent`), SDK (`FlowBuilder.probe`, `SimpleFlowClient.probe`, `ProbeNodeOptions`; add `.check()` for full 4-kind SDK parity), CLI (`simpleflow call <agent|synthesize>`), and Web Studio HUD/Inspector/i18n.
   - Remove `allow_noop`, `allowNoop`, `StepRecord.noop`, `RunEvent` (`step.completed`) `noop`, and provider-level `NO_OP:` prefix-parsing special cases across all drivers (`claude`, `codex`, `pi`, `antigravity`, `mock`). `SynthesizeResult.noopNotes` remains intact as a structured review bucket.
   - **Legacy Persisted Run Snapshots (Unsupported, Fail-Fast Diagnostic)**: Pre-ADR-0009 persisted run snapshots (`runs/<id>/flow.sf`, `state.flowScript`, or `state.json` steps with `type: "probe"`) are **not** silently migrated. Loading them for `resume`, `retry`, `fork`, or server inspection fails fast with `LegacyFlowSnapshotError` (`code: "LEGACY_PROBE_SNAPSHOT"`, HTTP `422` in `packages/server`) naming the `runId`, referencing ADR 0009, and advising a fresh run on the updated flow.
   - **Canonical Semantic Replacement Mapping**: Replace legacy `probe` steps explicitly with `agent readonly mode=resume from=[<target>]`. Because `agent` defaults to `mode=fresh` and `access=write`, callers migrating a `probe` node must specify `readonly` and `mode=resume from=...` explicitly rather than relying on implicit `probe` defaults.
3. **Preset & Skill Alignment**:
   - Remove redundant `quick_probe` from `implement-review-gate.sf` and `verify_probe` from `pr-convergence-fix.sf` so fix steps route directly back to parallel review fan-out, and remove removed-protocol `NO_OP` prefix wording from built-in Lens prompts.
   - Synchronize `docs/DESIGN.md`, `docs/guides/sf-dsl.md`, `README.md`, `README.zh-CN.md`, `SECURITY.md`, and `skills/simpleflow-orchestrator/**`.

## Revisit Conditions

- Do not reintroduce specialized LLM sub-kinds for presets of `agent` attributes; express variations via orthogonal `agent` parameters (`access`, `mode`, `from`, `lenses`, `output_schema`) or deterministic `check` nodes.
