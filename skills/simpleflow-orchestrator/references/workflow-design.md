# SimpleFlow Workflow Design Guide

A compact mental model for authoring and adapting `.sf` workflows. Mechanics already enforced by `simpleflow validate` / `simpleflow lint` / `--dry-run` (dangling `from=`, context races, missing gate loops, unguarded `check` edges, unused inputs, driver access effects, workspace write locks) are verified automatically before execution.

## 1. When to Split Nodes (5 Valid Boundaries)

Keep cohesive work inside a single Macro Agent (e.g., reading an issue + inspecting code + drafting a brief; or implementing + writing focused tests). Split into separate nodes **only** when crossing:

1. **Clean-Room Isolation (`mode=fresh`)**: An independent session audits work it did not author.
2. **Provider Diversity (`claude`, `codex`, `pi`, `antigravity`)**: Distinct CLI drivers and model families catch different blind spots.
3. **Permission Boundary (`none` / `readonly` / `write`)**: Separate read-only framing/review from code mutation or zero-tool synthesis.
4. **Deterministic `check` Boundary (`check`)**: Run local tests, linters, or schema validators via `shell: false` instead of spending LLM tokens.
5. **Gate Checkpoint (`gate`)**: Pause (`WAITING_HUMAN`, exit `20`) for owner decisions, tradeoffs, or scope sign-off—either via standalone CLI / `simpleflow ui` or brokered by a calling agent/bot that aligns with the human and runs `simpleflow resume <run_id> --decision-json '...'`.

## 2. Three Invocation Regimes & Preset Exemplars

Presets are **best-practice exemplars** meant to be adapted to your installed providers (`simpleflow doctor --json`) and project commands—not lowest-common-denominator stubs.

- **Tier 1 — Headless Review & Re-Verification (`exit 0`, no gate)**:
  - `pr-cross-vendor-review`: 3-vendor (`antigravity + codex + claude`) clean-room PR review with intentional high-risk axis overlap -> zero-tool `synth`. Anchor Codex prompts to `git diff` and directly affected call sites to prevent unbounded repo roaming.
  - `pr-delta-reverify`: 2-vendor (`codex + claude`) strict delta convergence verification (`delta-closure-discipline`) checking prior blocker closure and delta-only regressions.
  - `doc-design-review`: 2+1 (`antigravity + codex -> claude`) non-code audit for RFCs, specs, architecture drafts, docs, skills, and workflows.
  - `headless-diff-review`: Default-provider single-CLI / `mock`-ready 3-lens baseline.
- **Tier 2 — Headless Autonomous Convergence (`exit 0`, no gate)**:
  - `autonomous-deliver-converge`: `implement -> check_gate <-> fix_check -> 3-vendor review -> synth -> bounded auto_fix` (`visits.synth <= 2`, `max=2`, i.e. 1 initial review + up to 2 fix-and-reverify rounds with `synth ~>` / `auto_fix ~>` incremental closure context) `-> check_gate`, terminating in a read-only `closeout_report` that explicitly emits `CERTIFIED (PASS)`, `NEEDS_HUMAN_TRADEOFF`, `MAJOR_REWORK / BLOCKED`, or `UNCONVERGED` so unattended runs never silently look green.
- **Tier 3 — Curated Human Gate Exemplars (`exit 20`, pausable checkpoints)**:
  - `diff-review-gate` (**Primitive A**): Existing artifact -> 3 default-provider read-only lenses -> `synth` (`access=none`) -> `human_gate`.
  - `investigate-decide-gate` (**Primitive B**): Unknown problem -> neutral `frame` (no judgment lenses) -> paired `->` / `~>` fan-out to 3-vendor reviewers -> `synth` -> `decision_gate`.
  - `check-fix-review-gate` (**Primitive C Flagship**): Known spec -> `implement -> check_gate <-> fix -> 3-lens review -> synth -> human_gate -> revise -> check_gate` (default providers).
  - `pr-convergence-fix` (**Read-Only First + Write-on-Demand**): 3-vendor read-only PR audit -> `triage_gate` -> optional targeted `fix_residuals` -> re-review.

For uncertain multi-stage projects, prefer running **Primitive B** (`investigate-decide-gate`) first and **Primitive C** (`check-fix-review-gate`) or **Tier 2** (`autonomous-deliver-converge`) second as separate runs rather than building monolithic mega-graphs.

## 3. Resilient Convergence & Timeouts

- **Do not guess tight wall-clock `timeout=` per node**: Agents systematically misestimate task duration. SimpleFlow defaults CLI coding agents to **liveness-first idle timeouts** (no arbitrary wall-clock kill; only stalled silent processes time out).
- **Bound loops and enforce delta discipline**: Pair bounded `max=3..5` edges with `delta-closure-discipline` on revision/re-verification nodes so Round 2+ closes prior blockers without roaming the repo to invent fresh nitpicks.
- **Gate expensive LLM reviews behind deterministic `check` nodes**: Run tests/linters via `check` before fanning out to multi-vendor review so reviewers audit verified diffs.

## 4. Context Flow, `SynthesizeResult`, and the 4-Group Lens Catalog

- **`~>` clips each upstream section at 8,000 characters**: Ask `frame` / planning / delivery nodes for concise final summaries (`< 6,000` chars) so key details are never truncated.
- **Keep `synthesize` pure (`access=none`) and nit-free**: Every `synthesize` node explicitly sets `access=none` and enforces `SynthesizeResult` (`verdict`: `PASS | MINOR_FIX | NEEDS_HUMAN_TRADEOFF | MAJOR_REWORK`, `summary`, `actionable[]`, `tradeoffs[]` with `conflictSummary`, `scopeRisks[]`, `noopNotes[]`). Never emit `nit` in `actionable`; require `evidence_basis` and self-contained scenario explanations.
- **Compose Lenses across the 4 built-in groups (16 Lenses)** (`simpleflow list lenses`):
  - **Architecture, Design & Boundaries (5)**: `abstraction-level-check`, `contract-drift-and-boundary-check`, `mechanism-over-prompt`, `long-term-health`, `premise-and-overfitting-check`
  - **Reliability, Verification & Evidence (5)**: `root-cause-and-fail-fast`, `spec-completeness-audit`, `test-value-curation`, `evidence-and-provenance-honesty`, `observable-verification-and-negative-control`
  - **Governance, Restraint & Convergence (4)**: `trust-boundary-and-restraint`, `merge-closure-audit`, `delta-closure-discipline`, `rollout-cutover-and-reversibility`
  - **Synthesis & Decision Triage (2)**: `tradeoff-over-patching`, `signal-and-impact-calibration`
  Keep neutral framing nodes free of judgment lenses to avoid anchoring reviewers.

## 5. Provider × Access Reality & Parallel Execution

Check `--dry-run` X-ray (`accessEffect`) to verify what each CLI driver actually allows:
- `claude`: `none` = zero tools (`--tools "" --strict-mcp-config`); `readonly` = `Read,Glob,Grep,Bash` (`--allowedTools`, `--strict-mcp-config`, best-effort `/tmp`-only workspace soft constraint); `write` = full tools + `writeArgs`.
- `codex`: `readonly` = OS sandbox `-s read-only` (read-only local commands allowed); `write` = `-s workspace-write` (**`.git` is read-only**, so do not require `git commit` inside Codex sandboxed nodes); `none` = unsupported.
- `pi`: `none` = `--no-tools`; `readonly` = `--tools read,bash,grep,find,ls` + best-effort `/tmp`-only soft constraint; `write` = full tools + `writeArgs`; supports both `resume` (`--session`) and `fork` (`--fork`).
- `antigravity` (`agy`): `none` = `--settings` denying `read_file,write_file,edit_file,command` + `NO-EDIT CONSTRAINT`; `readonly` = `--settings` allowing `read_file,command` and denying `write_file,edit_file` + best-effort `/tmp`-only soft constraint; `write` = `--mode auto` / `writeArgs`; supports `resume` (`--resume`), degrades `fork` gracefully.

**Parallelism**:
- **Within one run**: Parallel `access=write` fan-out (e.g., `plan -> [impl_core, impl_web]` + `plan ~> [...]`) is supported for disjoint modules—SimpleFlow automatically injects an Owned-Paths split contract into the upstream coordinator and concurrent-sibling constraints into each write worker.
- **Across separate runs**: Concurrent read-only runs share `--cwd`; concurrent write-capable runs must use separate `git worktree` directories via `--cwd <worktree>`.

## 6. Deterministic `check` Gates & Pack Resources

When verification is a deterministic script, test suite, or linter, use a `check` node (`shell: false`) instead of wrapping the command in an LLM `agent`:

```sf
node verify check name="Test & Lint" cmd=["python3", "{{pack.resources}}/check.py"] sha256="<64-hex>" timeout=120000
implement -> verify
verify -> fix when="!steps.verify.ok" max=3
fix -> verify
verify -> [rev_arch, rev_contract, rev_reliability] when="steps.verify.ok"
verify ~> fix
```

- **Routing & Context**: `check` exits `COMPLETED` with `ok: exitCode === 0`, `exitCode`, `outputText`, and optional `data` (`$SIMPLEFLOW_STEP_DIR/report.json` or stdout JSON). Always guard outgoing control edges with `steps.<id>.ok` / `exitCode` to avoid `CHECK_UNGUARDED_OUTGOING`, and wire `verify ~> fix` so failure output feeds into the fixing agent.
- **Pack Resources & Integrity**: Optional `packs/<name>/resources/` directories resolve via `{{pack.resources}}` and `SIMPLEFLOW_PACK_RESOURCES`; add `sha256="..."` when you want fail-closed script integrity verification.
- **No Implicit Adversarial Policing**: Recommend idempotent, read-only check scripts as best practice, without expecting engine-enforced sandboxes or workspace-hash policing.
