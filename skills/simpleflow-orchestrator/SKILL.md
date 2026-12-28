---
name: simpleflow-orchestrator
description: Orchestrate multi-agent coding and review workflows with SimpleFlow (`simpleflow` CLI) across verified CLI providers (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`) — headless cross-vendor reviews, autonomous check-review-fix convergence, reusable engineering Lenses and directory packs (`packs/`), workflow linting (`simpleflow lint`), pausable Gate Checkpoints, and single-step delegation via `simpleflow call`. Use on demand when the user asks to use SimpleFlow, `.sf` workflows, or explicit multi-agent / cross-vendor orchestration without altering normal single-agent tasks.
---

# SimpleFlow Orchestrator

**SimpleFlow** (`simpleflow` CLI) wraps **outside** coding agent sessions for capabilities a single session cannot structurally provide alone: cross-vendor clean-room reviews, reusable `Lens` injection, deterministic `check` gates, bounded convergence loops, and pausable Decision Checkpoints (`gate`).

## Four Core Principles

1. **Macro boundaries over micro-steps**: A node is a full autonomous session. Split nodes only across a **Clean-Room**, **Provider**, **Permission (`none`/`readonly`/`write`)**, **Deterministic `check`**, or **Gate Checkpoint** boundary. SimpleFlow composes 4 orthogonal node kinds (`agent`, `synthesize`, `check`, `gate`); use a deterministic `check` node (`cmd=[...]`) instead of an LLM `agent` whenever verification is a script, test suite, or linter.
2. **Design for resilient convergence, not fragile one-shots**: Never guess tight wall-clock `timeout=` values (SimpleFlow guards liveness via idle timeouts by default). Prefer bounded loops (`max=N`) where deterministic checks or clean-room reviews drive incremental `mode=resume` continuation.
3. **Explicit data flow & independent perspectives**: `->` schedules control only; `~>` injects frozen context and cumulative multi-round `gateHistory`. Keep framing neutral (no judgment lenses) and keep `synthesize` zero-tool (`access=none`).
4. **Trust engine mechanics; reserve human authority for Gates**: Let `simpleflow run --dry-run` verify context wiring, driver access effects, and input keys before spending tokens. A `gate` is a pausable **Decision Checkpoint** (exit code **`20`**, `WAITING_HUMAN`): the calling agent or bot reads `pendingGate`, aligns with the human in plain language, and resumes the exact run via `simpleflow resume <run_id> --decision-json '...'` — the human does NOT have to take over the CLI manually (and agents must NEVER self-approve a gate).

For deeper graph design and verified provider sandbox/harness guidance before writing custom `.sf` workflows, read `references/workflow-design.md`.

## Three Invocation Regimes

Choose the regime that matches the caller and human involvement:

1. **Headless Subroutine (Tier 1 — Gate-Free, `exit 0`)**: Clean-room PR review, delta re-verification, or RFC/design review called inline by scripts, CI, or coding agents. Returns structured `SynthesizeResult` directly without pausing.
2. **Autonomous Convergence (Tier 2 — Gate-Free, `exit 0`)**: Unattended delivery loop combining `implement -> check -> fix -> 3-vendor review -> bounded auto-fix` with an explicit non-silent closeout report (`CERTIFIED`, `NEEDS_HUMAN_TRADEOFF`, `MAJOR_REWORK / BLOCKED`, or `UNCONVERGED`).
3. **Gate Checkpoint (Tier 3 — Pausable, `exit 20`)**: Workflows with explicit `gate` checkpoints for standalone CLI / `simpleflow ui` triage or bot-brokered human alignment followed by `simpleflow resume <run_id> --decision-json '...'`.

## Step 1: Discover Environment & Adapt a Preset Exemplar

Presets are **best-practice exemplars**, not rigid templates: inspect installed CLIs first and adapt `provider=` assignments (e.g., replace `provider=antigravity` with `claude` if `agy` is unavailable) and `check` commands to your local repository.

```bash
simpleflow doctor --json
simpleflow list flows
simpleflow list lenses
```

### 3-Tier Preset Flows (10)

| Tier | Flow ID | Providers | Best For |
| :--- | :--- | :--- | :--- |
| **Tier 1: Headless Review (`exit 0`)** | `pr-cross-vendor-review` | `antigravity + codex + claude` | 3-vendor clean-room PR review with high-risk axis overlap -> `synth` |
| **Tier 1: Headless Review (`exit 0`)** | `pr-deep-review-with-elevation` | default providers | 4 parallel runtime-perspective read-only branches -> read-only architectural elevation (`arch_elevation`) -> `synth` |
| **Tier 1: Headless Review (`exit 0`)** | `pr-delta-reverify` | `codex + claude` | Lean 2-vendor delta re-verify (`codex` static/in-memory + `claude` bounded synchronous test verify; optionally add `antigravity` on high-risk delta rounds) |
| **Tier 1: Headless Review (`exit 0`)** | `doc-design-review` | `antigravity + codex -> claude` | 2+1 review for RFCs, architecture drafts, specs, docs, skills, and workflows |
| **Tier 1: Headless Review (`exit 0`)** | `headless-diff-review` | default providers | Single-CLI / `mock`-ready 3-lens read-only diff review -> `synth` |
| **Tier 2: Autonomous (`exit 0`)** | `autonomous-deliver-converge` | `antigravity + codex + claude` | `implement -> check -> 3-vendor review -> auto_fix` (max 2 fix-reverify rounds, `visits.synth <= 2`) `-> closeout_report` |
| **Tier 3: Gate Checkpoint (`exit 20`)** | `diff-review-gate` | default providers | Primitive A: 3-lens read-only diff review -> `human_gate` |
| **Tier 3: Gate Checkpoint (`exit 20`)** | `investigate-decide-gate` | `antigravity + codex + claude` | Primitive B: neutral `frame` -> 3-vendor decision review -> `decision_gate` |
| **Tier 3: Gate Checkpoint (`exit 20`)** | `check-fix-review-gate` | default providers | Primitive C flagship: `implement -> check/fix -> 3-lens review -> human_gate -> revise` |
| **Tier 3: Gate Checkpoint (`exit 20`)** | `pr-convergence-fix` | `antigravity + codex + claude` | Read-only 3-vendor PR audit -> `triage_gate` -> targeted `fix_residuals` |

### 4-Group Built-in Lenses (19)

- **Architecture, Design & Boundaries (6)**: `abstraction-level-check`, `contract-drift-and-boundary-check`, `mechanism-over-prompt`, `long-term-health`, `premise-and-overfitting-check`, `architectural-elevation-and-anti-patch-stacking`
- **Reliability, Verification & Evidence (6)**: `root-cause-and-fail-fast`, `spec-completeness-audit`, `test-value-curation`, `evidence-and-provenance-honesty`, `observable-verification-and-negative-control`, `runtime-perspective-and-wiring-audit`
- **Governance, Restraint & Convergence (5)**: `trust-boundary-and-restraint`, `merge-closure-audit`, `delta-closure-discipline`, `rollout-cutover-and-reversibility`, `reader-perspective-and-clean-room-docs`
- **Synthesis & Decision Triage (2)**: `tradeoff-over-patching`, `signal-and-impact-calibration`

Inspect any preset or Lens live via `simpleflow export --flow <id>` / `simpleflow export --lens <id>` (offline copies of preset flows also live in `examples/`). Filter directory packs (`packs/<name>/{flows,lenses,resources}`) with `simpleflow list --pack <name>` (see `examples/packs/release-readiness-audit/` for a complete double-ended `check` sandwich exemplar), reference pack scripts via `{{pack.resources}}`, lint workflows via `simpleflow lint --all`, and pass external context files via repeatable `--inject-file <path>`. For quick single-step external agent delegation without a `.sf` graph, use `simpleflow call <agent|synthesize>`.

## Step 2: Validate with `--dry-run` X-Ray

Always dry-run with your actual `--input-json` before launching:

```bash
simpleflow run --script-stdin --input-json '{"task":"..."}' --dry-run --json <<'EOF'
<flow script>
EOF
```

Resolve any errors/warnings and inspect each node's effective `accessEffect`, `contextInputs`, and gate `routedActions` / `terminalActions`. For non-trivial custom graphs, briefly confirm the graph shape with the user first.

## Step 3: Run, Monitor, and Recover

```bash
simpleflow run --script-stdin --input-json '{"task":"..."}' --progress jsonl --json <<'EOF'
<flow script>
EOF
```

- **Never dump raw `events.jsonl`.** Monitor active or finished runs compactly:
  - `simpleflow status --cwd <repo> --json` (or `simpleflow status <run_id> --json` for parallel runs)
  - `simpleflow inspect <run_id> --summary --compact-gate --json`
  - `simpleflow inspect <run_id> --step <step_id> --stream-tail 20 --compact-gate --json`
- **Cross-repo run resolution**: `status`, `inspect`, `retry`, and `resume` automatically resolve `<run_id>` across repositories via `RunLocator` even when `--cwd` is omitted.
- **Parallel write runs**: Multiple read-only runs share `--cwd` safely; concurrent write-capable runs require an isolated `git worktree` passed via `--cwd <worktree>` (enforced fail-fast by workspace write lock).
- **Exit codes**: **`0`** (`COMPLETED`), **`20`** (`WAITING_HUMAN` -> Step 4), **`1`** (`FAILED`/`ABORTED` -> inspect via `simpleflow retry <run_id> --dry-run --json`, then `simpleflow retry <run_id> [--timeout <ms>] [--idle-timeout <ms>] --json`).

## Step 4: Broker the Gate Checkpoint & Resume

When a run exits with code **`20`**, it has paused cleanly at a Decision Checkpoint—the user does not need to operate the CLI directly:

1. Read `pendingGate` (`review.verdict`, `summary`, `actionable`, `tradeoffs`, `scopeRisks`, `allowedActions`, `routes`) via `simpleflow inspect <run_id> --summary --compact-gate --json`.
2. Present a concise, self-contained summary to the human in plain language and ask for their decision.
3. Once the human responds, map their decision into `GateDecision` JSON and resume the original run:

```bash
simpleflow resume <run_id> --decision-json '{"action":"approve","selectedItemIds":["F1"],"humanNote":"Keep API minimal."}' --json
```

Optional visual triage UI for standalone users: `simpleflow ui --open`.
