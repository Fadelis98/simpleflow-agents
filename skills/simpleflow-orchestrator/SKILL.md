---
name: simpleflow-orchestrator
description: Orchestrate multi-agent coding and review workflows with SimpleFlow (`simpleflow` CLI) — cross-vendor clean-room reviews (`claude` + `codex`), reusable engineering Lenses, bounded review-fix convergence loops, Human Gate triage, and delegating single steps via `simpleflow call`. Use on demand when the user asks to use SimpleFlow, `.sf` workflows, or explicit multi-agent / cross-vendor orchestration without altering normal single-agent tasks.
---

# SimpleFlow Orchestrator

**SimpleFlow** (`simpleflow` CLI) wraps **outside** coding agent sessions for capabilities a single agent loop cannot structurally provide alone: cross-vendor clean-room reviews, reusable `Lens` injection, bounded convergence loops, and explicit Human Gates (`gate`).

## Four Core Principles

1. **Macro boundaries over micro-steps**: A node is a full autonomous session. Split nodes only across a **Clean-Room**, **Provider**, **Permission (`readonly`/`write`/`none`)**, or **Human Gate** boundary—keep reading, planning, editing, and focused testing inside one cohesive node.
2. **Design for resilient convergence, not fragile one-shots**: Never assume a large task finishes in one pass or guess tight wall-clock `timeout=` values (SimpleFlow guards liveness via idle timeouts by default). Prefer generous bounded loops where independent review/verification drives incremental continuation (`mode=resume`).
3. **Explicit data flow & independent perspectives**: `->` schedules control only; `~>` injects frozen context and cumulative multi-round `gateHistory`. Keep framing neutral (no judgment lenses) so parallel `mode=fresh` reviewers stay unbiased.
4. **Trust engine mechanics; reserve human authority for Gates**: Let `simpleflow run --dry-run` verify context wiring, driver tool permissions, and input keys before spending tokens. When a run exits with code **`20`** (`WAITING_HUMAN`), **STOP immediately**, present `pendingGate` to the user, and wait for explicit approval before running `simpleflow resume`.

For deeper graph design guidance before writing custom `.sf` workflows, read `references/workflow-design.md`.

## Step 1: Discover Environment & Start From a Preset

Check available providers and presets first—adapt the closest preset rather than authoring from scratch:

```bash
simpleflow doctor --json
simpleflow list flows
simpleflow list lenses
```

| Need | Preset Flow | Category |
| :--- | :--- | :--- |
| Audit an existing diff / branch / doc (read-only) | `diff-review-gate` | Primitive A |
| Investigate an unknown issue / design choice (cross-vendor) | `investigate-decide-gate` | Primitive B |
| Implement a known spec + auto-convergence loop + Gate | `implement-review-gate` | Primitive C |
| End-to-end Issue framing -> Scope Gate -> delivery -> closeout | `issue-to-delivery` | Composite (B + C) |
| Converge an open PR -> triage -> targeted residual fix | `pr-convergence-fix` | Composite (A + write-on-demand) |

Inspect any preset or Lens live via `simpleflow export --flow <id>` / `simpleflow export --lens <id>` (offline copies of preset flows also live in `examples/`). For quick one-off external agent delegation without writing a `.sf` graph, use `simpleflow call <agent|probe|synthesize>`.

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
- **Parallel write runs**: Multiple read-only runs share `--cwd` safely; concurrent write-capable runs require an isolated `git worktree` passed via `--cwd <worktree>` (enforced fail-fast by workspace write lock).
- **Exit codes**: **`0`** (`COMPLETED`), **`20`** (`WAITING_HUMAN` -> Step 4), **`1`** (`FAILED`/`ABORTED` -> inspect via `simpleflow retry <run_id> --dry-run --json`, then `simpleflow retry <run_id> [--timeout <ms>] [--idle-timeout <ms>] --json`).

## Step 4: Present Human Gate & Resume

Summarize `pendingGate` (`review.verdict`, `summary`, `actionable`/`tradeoffs`/`scopeRisks`, `allowedActions`, `routes`) to the user. After explicit user direction, map intent to `GateDecision` JSON and resume:

```bash
simpleflow resume <run_id> --decision-json '{"action":"approve","selectedItemIds":["F1"],"humanNote":"Keep API minimal."}' --json
```

Optional visual triage UI: `simpleflow ui --open`.
