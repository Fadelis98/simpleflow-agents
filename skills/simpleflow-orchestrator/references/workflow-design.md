# SimpleFlow Workflow Design Guide

A compact mental model for authoring and adapting `.sf` workflows. Mechanics already enforced by `simpleflow validate` / `simpleflow lint` / `--dry-run` (dangling `from=`, context races, missing gate loops, unguarded `check` edges, unused inputs, driver access effects, workspace write locks) are verified automatically before execution.

## 1. When to Split Nodes (5 Valid Boundaries)

Keep cohesive work inside a single Macro Agent (e.g., reading an issue + inspecting code + drafting a brief; or implementing + writing focused tests). Split into separate nodes **only** when crossing:

1. **Clean-Room Isolation (`mode=fresh`)**: An independent session audits work it did not author.
2. **Provider Diversity (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`)**: Distinct CLI drivers and model families catch different blind spots.
3. **Permission Boundary (`none` / `readonly` / `write`)**: Separate read-only framing/review from code mutation or zero-tool synthesis.
4. **Deterministic `check` Boundary (`check`)**: Run local tests, linters, or schema validators via `shell: false` instead of spending LLM tokens.
5. **Gate Checkpoint (`gate`)**: Pause (`WAITING_HUMAN`, exit `20`) for owner decisions, tradeoffs, or scope sign-off—either via standalone CLI / `simpleflow ui` or brokered by a calling agent/bot that aligns with the human and runs `simpleflow resume <run_id> --decision-json '...'`.

## 2. Three Invocation Regimes & Preset Exemplars

Presets are **best-practice exemplars** meant to be adapted to your installed providers (`simpleflow doctor --json`) and project commands—not lowest-common-denominator stubs.

- **Tier 1 — Headless Review & Re-Verification (`exit 0`, no gate)**:
  - `pr-cross-vendor-review`: 3-vendor (`antigravity + codex + claude`) clean-room PR review with intentional high-risk axis overlap -> zero-tool `synth` (`claude`, `access=none`). Align each reviewer with its verified sandbox and harness profile: concise targeted read-only dynamic probes with a `<= 15-20 KB` budget on `antigravity`, diff-anchored static/in-memory analysis on `codex` (avoiding disk-writing test runners), and bounded synchronous verification commands on `claude`.
  - `pr-deep-review-with-elevation`: 4 parallel runtime-perspective read-only branches (Production Assembly & Config Wiring, Lifecycle & Fault Paths, Boundary Inputs & Caller Ergonomics, Boundedness & Silent-Degradation Observability) with explicit `<= 6,000` character budgets (preserving complete `~>` handoffs under the 8,000-char section cap) and `evidence_basis` -> read-only **Architectural Elevation & Anti-Patch-Stacking** (`arch_elevation`) clustering cross-branch structural root causes and verifying real caller blast radius -> zero-tool `synth` (`access=none`).
  - `pr-delta-reverify`: Lean 2-vendor (`codex` static/in-memory + `claude` bounded synchronous dynamic/test verification -> `claude` `access=none` `synth`) strict delta convergence verification (`delta-closure-discipline`) checking prior blocker closure and delta-only regressions. On high-risk multi-blocker delta rounds, optionally add an `antigravity` `readonly` branch for targeted lightweight dynamic runtime probing (with the same `<= 15-20 KB` conciseness budget).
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
- **Compose Lenses across the 4 built-in groups (19 Lenses)** (`simpleflow list lenses`):
  - **Architecture, Design & Boundaries (6)**: `abstraction-level-check`, `contract-drift-and-boundary-check`, `mechanism-over-prompt`, `long-term-health`, `premise-and-overfitting-check`, `architectural-elevation-and-anti-patch-stacking`
  - **Reliability, Verification & Evidence (6)**: `root-cause-and-fail-fast`, `spec-completeness-audit`, `test-value-curation`, `evidence-and-provenance-honesty`, `observable-verification-and-negative-control`, `runtime-perspective-and-wiring-audit`
  - **Governance, Restraint & Convergence (5)**: `trust-boundary-and-restraint`, `merge-closure-audit`, `delta-closure-discipline`, `rollout-cutover-and-reversibility`, `reader-perspective-and-clean-room-docs`
  - **Synthesis & Decision Triage (2)**: `tradeoff-over-patching`, `signal-and-impact-calibration`
  Keep neutral framing nodes free of judgment lenses to avoid anchoring reviewers.

## 5. Provider × Access Reality, Harness Calibration & Parallel Execution

Check `--dry-run` X-ray (`accessEffect`) to verify what each CLI driver actually allows, and anchor multi-vendor role splits to **observable sandbox boundaries, tool enforcement, and cross-vendor orthogonality** rather than unverified personality assumptions:

- `claude`:
  - `none` = verified hard zero-tool mode (`tools=[]` via `--tools "" --strict-mcp-config`), making `claude` the recommended default for pure `synthesize` nodes and claim-vs-reality calibration.
  - `readonly` = `Read,Glob,Grep,Bash` (`--allowedTools`, `--strict-mcp-config`, best-effort `/tmp`-only workspace soft constraint). In Bash-enabled `readonly` review nodes, run **single bounded synchronous commands with explicit timeouts**—forbid custom background `while`/`sleep` polling loops (which can burn minutes waiting and exit with empty or stub responses)—and require emitting the full final structured review body.
  - `write` = full tools + `writeArgs`.
- `codex`:
  - `readonly` = OS Landlock sandbox (`-s read-only`), which mounts **both the workspace and `/tmp` read-only** (`EROFS` / `Errno 30`). Asking Codex `readonly` nodes to run disk-writing test runners (e.g., `pytest` writing caches or temp files) wastes turns; instead anchor prompts strictly to `git diff` and directly affected call sites for static call-chain, state-machine timing, concurrency/lease interleaving, and upgrade/contract-compatibility analysis plus zero-disk in-memory probes (`python3 -c` / `node -e` with no file writes).
  - `write` = `-s workspace-write` (**`.git` is read-only**, so do not require `git commit` inside Codex sandboxed nodes).
  - `none` = unsupported.
- `pi`:
  - `none` = `--no-tools`; `readonly` = `--tools read,bash,grep,find,ls` + best-effort `/tmp`-only soft constraint; `write` = full tools + `writeArgs`; supports both `resume` (`--session`) and `fork` (`--fork`).
- `antigravity` (`agy`):
  - `none` = `--settings` denying `read_file,write_file,edit_file,command` + `NO-EDIT CONSTRAINT`.
  - `readonly` = `--settings` allowing `read_file,command` and denying `write_file,edit_file` + best-effort `/tmp`-only soft constraint. Well suited for pairing static review with concise, targeted lightweight dynamic runtime probes on key changed paths; always pair it with an explicit output conciseness budget (`<= 15-20 KB`, evidence-only with `file:line` citations and minimal repros, never dumping long raw code blocks or full logs) to keep downstream synthesis payloads and `~>` context handoffs crisp.
  - `write` = `--mode auto` / `writeArgs`; supports `resume` (`--resume`), degrades `fork` gracefully.
- `dsh` (DeepSeek Harness, requires Node `>= 24.22.3`, reads `DEEPSEEK_API_KEY` + optional `DEEPSEEK_BASE_URL` or intranet gateway via `--patch`):
  - `none` = hard zero-tool mode (`--permission-mode read-only --approval-policy never` + per-call temporary `--patch` disabling all 15 tool plugins, cleaned up in `finally` without touching `$DSH_HOME`).
  - `readonly` = `--permission-mode read-only --approval-policy never` + best-effort `/tmp`-only soft constraint.
  - `write` = `--permission-mode workspace-write --approval-policy never` + `writeArgs` (e.g. `--add-dir`); supports `resume` (`--session-id`), degrades `fork` gracefully; dynamic model selection via `model: "<model>"` (defaults to `deepseek-official`) or `model: "<route-provider>/<model>"` paired with `extraArgs: ["--patch", "<gateway.yml>"]`.
- `qwen` (Qwen Code, delegates auth/model routing to `~/.qwen/settings.json` or explicit `--model` / `--reasoning-effort` / `--thinking`):
  - `none` = verified hard zero-tool mode (`tools=[]` via `--tools "" --strict-mcp-config`), suitable for pure `synthesize` nodes.
  - `readonly` = `Read,Glob,Grep,Bash` (`--tools` + `--allowed-tools` + `--strict-mcp-config`) + best-effort `/tmp`-only soft constraint.
  - `write` = `--permission-mode bypass_permissions` (or caller-supplied `writeArgs`); supports both native `resume` (`--resume`) and `fork` (`--resume ... --fork-session`).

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
- **Pack Resources & Integrity**: Optional `packs/<name>/resources/` directories resolve via `{{pack.resources}}` and `SIMPLEFLOW_PACK_RESOURCES`; add `sha256="..."` when you want fail-closed script integrity verification. Flows loaded directly from `packs/<name>/flows/*.sf` also auto-resolve sibling `packs/<name>/lenses/*.yaml`.
- **No Implicit Adversarial Policing**: Recommend idempotent, read-only check scripts as best practice, without expecting engine-enforced sandboxes or workspace-hash policing.

## 7. Reusable Workflow Design Patterns

Compose these patterns with existing `.sf` primitives (`mode=fresh`, `~>`, `check`, `provider=`, top-level `coding_provider`/`decision_provider`) or single-step `simpleflow call`:

- **Double-Ended Deterministic `check` Sandwich** (see `examples/packs/release-readiness-audit/`):
  - *Front `check`*: Extract exact repository/workspace facts into `schema=JsonObject` before fanning out via `when="steps.<preflight>.ok"` and `preflight ~> [auditors, synth]`, so LLM reviewers never waste tokens counting files or guessing layout.
  - *Tail `check`*: Keep `synthesize` focused on strict JSON (`access=none`, `schema=JsonObject`) and delegate fail-closed schema validation plus deterministic Markdown/JSON report rendering to a terminal `check` script reading `$SIMPLEFLOW_RUN_DIR/state.json`.
- **Parameterized Single-Flow Multi-Vendor Switching**:
  - Leave audit nodes unpinned (relying on configured `defaultCodingProvider`/`defaultDecisionProvider` or optional flow defaults) so one `.sf` file switches cleanly across `--provider mock --decision-provider mock`, single-CLI (`--provider claude --decision-provider claude`), and 2-vendor (`--provider codex --decision-provider claude`) modes via CLI flags without duplicating `.sf` files.
- **Explicit `evidence_basis` & Conciseness Budgets**:
  - Require every read-only review branch to tag findings with `evidence_basis` (`direct_verification | static_inference | visibility_limit`) and enforce an explicit output budget: target **`<= 6,000` characters** for nodes feeding downstream `~>` edges (matching SimpleFlow's 8,000-char `~>` section cap without clipping) and **`<= 12-15 KB`** for branches consumed directly by `synthesize` `from=[...]`, keeping outputs evidence-only with `file:line` and zero raw file dumps.
- **Architectural Elevation Before Synthesis** (see `pr-deep-review-with-elevation`):
  - On deep multi-branch reviews, fan 3-4 orthogonal read-only branches into a single read-only `arch_elevation` node (`architectural-elevation-and-anti-patch-stacking`) that clusters findings by structural root cause and verifies caller blast radius before final zero-tool synthesis.
- **Strong-Bookends + High-Throughput Executor**:
  - *Opening bookend* (frontier model): Lock down typed contracts, a single execution spine, and deterministic AST/contract `check` guards before bulk coding starts.
  - *Bulk implementation & checklist closure* (high-throughput executor such as `qwen` or `dsh`): Require no silent fallbacks, live `effective_*` runtime readback (never input echoing), non-default sentinel tests covering cross-flag combinations, and repo-wide sibling + orphan file/symbol sweeps.
  - *Closing bookend* (frontier review/synthesis): Emit mechanism-explicit remediation items (`trigger -> file:line -> expected contract -> negative control`) so follow-up fixes close root causes cleanly without roaming.
- **Context-Isolated Clean-Room Docs**:
  - Run user-doc authoring or auditing in `mode=fresh` with `lenses=[reader-perspective-and-clean-room-docs]` (via `.sf` or `simpleflow call agent --lenses reader-perspective-and-clean-room-docs --inject-file ...`).
  - Feed **only** extracted public surface facts (`--help` output, public schemas, working examples)—do **not** wire (`~>`) raw implementation worklogs, audit transcripts, or debugging history into doc writers, which causes rubric/worklog mirroring.
  - Pair the pass with a deterministic out-of-tree clean-environment blind walkthrough `check` (fresh temp CWD, no pre-warmed caches or undocumented env vars) plus link/`#anchor` verification.
