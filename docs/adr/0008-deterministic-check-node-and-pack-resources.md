# ADR 0008: Deterministic `check` Node and Optional `packs/<name>/resources/`

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-12-07
- **Status**: Accepted

## Context

SimpleFlow workflows often need deterministic verification steps (test suites, linters, schema validators, static checks) alongside LLM-driven `agent`, `probe`, and `synthesize` nodes. Previously, teams either wrapped scripts inside LLM `agent`/`probe` prompts (wasting tokens and introducing non-determinism) or ran checks outside the graph.

## Decision

1. **First-Class `check` Node**: Extend `FlowNodeKindSchema` with `"check"`:
   - **DSL syntax**: `node <id> check cmd=["python3", "{{pack.resources}}/check.py", "arg"] [sha256="<64-hex>"] [timeout=60000] [schema=JsonObject] [name="..."] [at=x,y]`
   - **Execution**: Interpolate each `cmd` element with template context (including `pack: { name, resources }`) and spawn directly with `shell: false` (fixed `argv`, zero shell parsing/injection). Default timeout is `ctx.timeoutOverrideMs ?? node.timeout_ms ?? 300_000`.
   - **Non-policing Environment**: Provide `SIMPLEFLOW_RUN_ID`, `SIMPLEFLOW_STEP_ID`, `SIMPLEFLOW_STEP_ITERATION`, `SIMPLEFLOW_CWD`, `SIMPLEFLOW_RUN_DIR`, `SIMPLEFLOW_STEP_DIR` (created before execution), and `SIMPLEFLOW_PACK_RESOURCES` (when available).
   - **Optional `sha256` Integrity Check**: When `node.sha256` is set, resolve the target script path from rendered `cmd` (prefer `cmd[1]` if `cmd[0]` is a bare command name like `python3`/`node`/`bash` and `cmd[1]` exists; otherwise `cmd[0]` if it exists, then `cmd[1]`). Fail-closed (`status: "FAILED"`) on missing file or hash mismatch.
   - **Exit & Data Semantics**:
     - Missing executable, spawn error, timeout, abort, `sha256` mismatch, or explicit `output_schema: "JsonObject"` parse failure -> step `FAILED`.
     - Normal process exit (including non-zero `exitCode`) -> step `COMPLETED` with `ok: exitCode === 0`, `exitCode`, `outputText`, and `data` (parsed from `$SIMPLEFLOW_STEP_DIR/report.json` if present, else stdout if valid JSON object; explicit `output_schema: "JsonObject"` requires a valid JSON object).
   - **Routing & Context**: `check` nodes support `when="steps.<id>.ok == true"`, `when="steps.<id>.exitCode != 0"`, `when="steps.<id>.data.<k>"`, and `check ~> agent` context injection. `CHECK_UNGUARDED_OUTGOING` warns when outgoing control edges include an unconditional edge or none reference `ok`/`exitCode`.
2. **Optional `packs/<name>/resources/` Convention**: `loadFlows` attaches `resourcesDir` (`join(packsRoot, pack, "resources")`) to pack-scoped flows so `{{pack.resources}}` resolves deterministically. Single-file `.sf` (`bundleFlowWithLenses`) remains untouched.
3. **Design Principle ("No Implicit Adversarial Policing")**: Do NOT add read-only workspace policing, directory-hash guards, OS sandboxes (`bwrap`), or artificial path restrictions to `check` nodes. Recommend idempotent, read-only usage as best practice.

## Non-Goals & Follow-Up Observation Notes

- **Non-Goals**: Never add shell pipeline DSLs, container sandboxes, build caches, matrix runs, or secret vaults to SimpleFlow's engine.
- **Existing Over-Policing Observations (Out of Scope for This Slice)**:
  1. Brittle hardcoded `READONLY_BUILTIN_TOOLS` whitelist in `packages/core/src/providers/claude.ts` (and `codex.ts` `access=none` hard reject).
  2. Rigid `gitBefore/gitAfter` hard throw in `packages/core/src/engine/step-executors.ts` that discards valid readonly review output on untracked cache files.

## Revisit Conditions

- Revisit if `packs/<name>/resources/` requires explicit manifest/checksum locking across remote registries.
