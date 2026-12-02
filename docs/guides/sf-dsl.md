# `.sf` Workflow DSL Reference

> **Document class**: Fact (user-facing `.sf` syntax and execution semantics reference).

SimpleFlow workflows are plain-text `.sf` files that compile cleanly to a typed Graph IR and sync bi-directionally with the visual Studio canvas.

---

## 1. File Structure

```sf
flow my-workflow "Display Name"
desc "Optional one-line description of what this workflow accomplishes."
coding_provider claude
decision_provider anthropic
lenses [abstraction-level-check]
max_steps 40
concurrency 4

lens custom-guard "Custom Guard" tags=[review] "Check for breaking public API changes."

node plan agent readonly lenses=[spec-completeness-audit] """
Propose a concise plan for:
{{input.task}}
"""

node gate_plan gate actions=[approve, revise, abort] "Approve or revise the plan."

node build agent mode=fresh """
Implement the approved plan cleanly.
"""

plan -> gate_plan
gate_plan -> plan  when="steps.gate_plan.action == 'revise'" max=3 label="Revise"
gate_plan -> build when="steps.gate_plan.action == 'approve'" label="Build"
plan ~> build label="Approved Plan"
gate_plan ~> [plan, build] label="Human Notes"
```

---

## 2. Node Kinds & Default `access`

| Kind | Purpose | Default `access` | Typical Provider |
| :--- | :--- | :--- | :--- |
| `agent` | Long-horizon coding or read-only review session | `write` (`readonly` if `readonly` flag set) | Tier 1 CLI (`claude`, `codex`, `pi`) |
| `probe` | Focused read-only inspection / verification step | `readonly` | Tier 1 CLI (`claude`, `codex`, `pi`) |
| `synthesize` | Deduplicate & structure upstream outputs into review buckets | `none` | Tier 2 API (`anthropic`, `openai`, `gemini`, `deepseek`) or `claude` |
| `gate` | Pause run (`WAITING_HUMAN`, exit code `20`) for human decision | n/a | Human (CLI `resume` or Web Studio) |

### Orchestrable Node `access`

Override permissions on any executable node with `access=none|readonly|write`:
- `none`: No workspace tools or filesystem access (stateless reasoning / synthesis; supported by Tier 2 APIs and `claude`; rejected by `codex` and `pi`).
- `readonly`: Read-only workspace inspection enforced fail-closed by `claude` (`--tools Read,Glob,Grep` + `--strict-mcp-config`) and `codex` (`-s read-only`); best-effort / advisory on `pi`.
- `write`: Full workspace edit/execution access (driver applies `writeArgs` only in write mode).

---

## 3. Control Edges (`->`) vs Context Edges (`~>`)

Understanding the difference between `->` and `~>` is key to writing clean `.sf` graphs:

- **`a -> b` (Control Edge)**: schedules `b` after `a` completes. **Does NOT automatically copy `a`'s text output into `b`.**
  - Fan-out: `implement -> [rev_arch, rev_health, rev_spec]`
  - Fan-in: `[rev_arch, rev_health, rev_spec] -> synth`
  - Conditional routing: `human_gate -> revise when="steps.human_gate.action == 'revise'" max=3 label="Revise"`
- **`a ~> b` (Context Edge)**: injects `a`'s read-only output (or cumulative multi-round `gateHistory` when `a` is a `gate`) into `b`'s prompt context **without triggering `b` to run**.
  - Example: `plan ~> build` passes the plan into `build` only when `build` runs.
  - Example: `human_gate ~> [rev_arch, rev_health, synth]` feeds all prior human decisions, adopted items, and deferred tradeoffs into every re-review round so reviewers do not repeat rejected suggestions.

SimpleFlow validates graphs statically (`simpleflow validate` and `simpleflow run --dry-run`) and checks for:
- **Hard errors**: `mode=fork` without `from=<step>`, non-loop `mode=resume` without `from=<step>`, `~>` targeting a `gate`, and conflicting `access`/`readonly` flags.
- **Actionable warnings**: `SILENT_CONTEXT_DISCONNECT` (including `synthesize -> gate -> fresh agent`), `CONTEXT_EDGE_RACE` (`a ~> b` where `a` is not upstream of `b`), `GATE_LOOP_HISTORY_MISSING` (looping gate without `~>` history feedback), `PARALLEL_WRITE_BATCH`, and `INPUT_KEY_UNUSED` / `INPUT_KEY_MISSING` when `--input-json` is passed to `--dry-run`.
- **Automatic parallel-write coordination**: when a producer node fans out to ≥2 concurrent `access=write` nodes in the same run, SimpleFlow automatically injects an Owned-Paths split contract into the upstream coordinator and concurrent-sibling constraints into each write worker. For parallel **separate runs** that write files, create an isolated `git worktree` and pass `--cwd <worktree>` (enforced by a live PID active-write lock).

---

## 4. Session Lifecycle (`mode=` & `from=`)

For `agent` and `probe` nodes:
- `mode=fresh` (default): starts a clean-room session with no prior conversation bias.
- `mode=resume from=<step_id>`: continues the previous provider session from `<step_id>` (or first completed step in `from=[step_a, step_b]`).
- `mode=fork from=<step_id>`: forks the upstream provider session without mutating the original session (gracefully degrades if a CLI lacks native fork).

> **Note**: On `synthesize` nodes, `from=[rev_a, rev_b]` selects which upstream steps' outputs are merged into `## Upstream Inputs` (defaults to incoming `->` edges if omitted).

---

## 5. Safe Expressions & Prompt Templating

`when="..."` expressions are evaluated by a safe parser (no `eval` / `new Function`):
- Supported variables: `input.*`, `steps.<id>.action`, `steps.<id>.status`, `steps.<id>.data.*`, `steps.<id>.verdict`
- Supported operators: `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`, `in`, parentheses

Prompt templates support `{{...}}` interpolation:
- `{{input.task}}` — field from `--input-json` or `--input-file`
- `{{steps.<id>.outputText}}` — full text output of a completed step
- `{{steps.<id>.data}}` — structured JSON output of a step

---

## 6. Handy CLI Utilities

```bash
# Validate all flows, lenses, and config (including AST disconnect warnings)
simpleflow validate

# Canonicalize and format a .sf file in place
simpleflow format path/to/flow.sf --write

# Export a self-contained .sf file with referenced Lenses bundled inline, or inspect a single Lens
simpleflow export --flow diff-review-gate --bundle-lenses
simpleflow export --lens abstraction-level-check

# Run a single atomic primitive without writing a .sf file
simpleflow call probe --readonly --prompt "Summarize public exports in packages/core"
```
