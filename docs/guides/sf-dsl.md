# `.sf` Workflow DSL Reference

> **Document class**: Fact (user-facing `.sf` syntax and execution semantics reference).

SimpleFlow workflows are plain-text `.sf` files that compile cleanly to a typed Graph IR and sync bi-directionally with the visual Studio canvas.

---

## 1. File Structure

```sf
flow my-workflow "Display Name"
desc "Optional one-line description of what this workflow accomplishes."
coding_provider claude
decision_provider claude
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
| `agent` | Long-horizon coding, inspection, or read-only review session | `write` (`readonly` if `readonly` flag set) | CLI (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`) |
| `synthesize` | Deduplicate & structure upstream outputs into review buckets | `none` | CLI (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`) |
| `gate` | Pausable Decision Checkpoint (`WAITING_HUMAN`, exit code `20`) for human or bot-brokered triage | n/a | Human (CLI `resume`, Web Studio, or agent-brokered `resume`) |
| `check` | Deterministic local command/script gate (`shell: false`) | n/a | Local OS process (no LLM) |

### Orchestrable Node `access`

Override permissions on any executable node with `access=none|readonly|write`:
- `none`: No workspace tools or filesystem access (stateless reasoning / zero-tool `synthesize`; verified hard zero-tool enforcement on `claude` and `qwen` via `--tools "" --strict-mcp-config`, and on `dsh` via temporary `--patch` disabling all 15 tool plugins; supported on `pi` and best-effort `antigravity`, rejected by `codex`).
- `readonly`: Read-only workspace inspection enforced via OS Landlock sandbox on `codex` (`-s read-only`, mounting both workspace and `/tmp` read-only—favor static analysis and zero-disk in-memory probes over disk-writing test runners), and CLI tool/permission allowlists + best-effort `/tmp`-only workspace constraints on `claude` (`Read,Glob,Grep,Bash` + `--strict-mcp-config`; use single bounded synchronous commands without background `while`/`sleep` polling loops), `qwen` (`Read,Glob,Grep,Bash` via `--tools`/`--allowed-tools` + `--strict-mcp-config`), `pi` (`--tools read,bash,grep,find,ls`), `antigravity` (`--settings` allowing `read_file,command` and denying `write_file,edit_file`; pair targeted dynamic probes with a concise `<= 15-20 KB` output budget), and `dsh` (`--permission-mode read-only --approval-policy never`).
- `write`: Full workspace edit/execution access (driver applies `writeArgs` only in write mode).

### Deterministic `check` Nodes

Use `check` for deterministic verification (test suites, linters, schema validators) without spending LLM tokens:

```sf
node verify check name="Unit Tests" cmd=["python3", "{{pack.resources}}/check.py", "--strict"] sha256="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" timeout=120000 schema=JsonObject
```

- **Syntax**: `node <id> check cmd=[...] [sha256="<64-hex>"] [timeout=<ms>] [schema=JsonObject] [name="..."] [at=x,y]`
- **Execution (`shell: false`)**: Each `cmd` element is template-interpolated (including `{{pack.resources}}` for pack-scoped flows) and spawned directly with `shell: false` (default timeout `300_000` ms).
- **Non-policing Environment**: SimpleFlow sets `SIMPLEFLOW_RUN_ID`, `SIMPLEFLOW_STEP_ID`, `SIMPLEFLOW_STEP_ITERATION`, `SIMPLEFLOW_CWD`, `SIMPLEFLOW_RUN_DIR`, `SIMPLEFLOW_STEP_DIR` (created before execution), and `SIMPLEFLOW_PACK_RESOURCES` (when available).
- **Optional `sha256` Integrity Check**: When `sha256` is set, SimpleFlow hashes the target script from `cmd` (preferring `cmd[1]` when `cmd[0]` is a bare interpreter like `python3`/`node`/`bash`) and fails closed (`FAILED`) on missing file or mismatch.
- **Exit & Data Semantics**:
  - Missing executable, spawn error, timeout, abort, `sha256` mismatch, or explicit `schema=JsonObject` parse failure -> step `FAILED`.
  - Normal process exit (including non-zero `exitCode`) -> step `COMPLETED` with `ok: exitCode === 0`, `exitCode`, `outputText`, and `data` (parsed from `$SIMPLEFLOW_STEP_DIR/report.json` if present, else stdout if valid JSON object).
- **Routing & Context**: Route with `when="steps.<id>.ok"`, `when="!steps.<id>.ok"`, `when="steps.<id>.exitCode != 0"`, or `when="steps.<id>.data.<k>"`, and pass failure output or preflight facts via `check ~> agent`. `simpleflow validate` / `lint` emits `CHECK_UNGUARDED_OUTGOING` if an outgoing control edge is unguarded or ignores `ok`/`exitCode` (terminal `check` nodes such as deterministic report renderers have zero outgoing edges and require no guard).
- **Best Practice**: Prefer idempotent, read-only check scripts (see [Release Readiness Audit Pack](../../examples/packs/release-readiness-audit/README.md) for a runnable double-ended `check` sandwich). SimpleFlow does not impose OS sandboxes or workspace-hash policing on `check` nodes.

---

## 3. Control Edges (`->`) vs Context Edges (`~>`)

Understanding the difference between `->` and `~>` is key to writing clean `.sf` graphs:

- **`a -> b` (Control Edge)**: schedules `b` after `a` completes. **Does NOT automatically copy `a`'s text output into `b`.**
  - Fan-out: `implement -> [rev_arch, rev_contract, rev_reliability]`
  - Fan-in: `[rev_arch, rev_contract, rev_reliability] -> synth`
  - Conditional routing: `human_gate -> revise when="steps.human_gate.action == 'revise'" max=3 label="Revise"`
- **`a ~> b` (Context Edge)**: injects `a`'s read-only output (or cumulative multi-round `gateHistory` when `a` is a `gate`) into `b`'s prompt context **without triggering `b` to run**.
  - Example: `plan ~> build` passes the plan into `build` only when `build` runs.
  - Example: `human_gate ~> [rev_arch, rev_contract, rev_reliability, synth]` feeds all prior human decisions, adopted items, and deferred tradeoffs into every re-review round so reviewers do not repeat rejected suggestions.

SimpleFlow validates graphs statically (`simpleflow validate` and `simpleflow run --dry-run`) and checks for:
- **Hard errors**: `mode=fork` without `from=<step>`, non-loop `mode=resume` without `from=<step>`, `~>` targeting a `gate`, and conflicting `access`/`readonly` flags.
- **Actionable warnings**: `SILENT_CONTEXT_DISCONNECT` (including `synthesize -> gate -> fresh agent`), `CONTEXT_EDGE_RACE` (`a ~> b` where `a` is not upstream of `b`), `GATE_LOOP_HISTORY_MISSING` (looping gate without `~>` history feedback), `PARALLEL_WRITE_BATCH`, and `INPUT_KEY_UNUSED` / `INPUT_KEY_MISSING` when `--input-json` is passed to `--dry-run`.
- **Automatic parallel-write coordination**: when a producer node fans out to ≥2 concurrent `access=write` nodes in the same run, SimpleFlow automatically injects an Owned-Paths split contract into the upstream coordinator and concurrent-sibling constraints into each write worker. For parallel **separate runs** that write files, create an isolated `git worktree` and pass `--cwd <worktree>` (enforced by a live PID active-write lock).

---

## 4. Session Lifecycle (`mode=` & `from=`)

For `agent` nodes:
- `mode=fresh` (default): starts a clean-room session with no prior conversation bias.
- `mode=resume from=<step_id>`: continues the previous provider session from `<step_id>` (or first completed step in `from=[step_a, step_b]`).
- `mode=fork from=<step_id>`: forks the upstream provider session without mutating the original session (gracefully degrades if a CLI lacks native fork).

> **Note**: On `synthesize` nodes, `from=[rev_a, rev_b]` selects which upstream steps' outputs are merged into `## Upstream Inputs` (defaults to incoming `->` edges if omitted).

---

## 5. Safe Expressions & Prompt Templating

`when="..."` expressions are evaluated by a safe parser (no `eval` / `new Function`):
- Supported variables: `input.*`, `steps.<id>.action`, `steps.<id>.status`, `steps.<id>.ok`, `steps.<id>.exitCode`, `steps.<id>.data.*`, `steps.<id>.verdict`, `visits.<id>` (execution count for any declared node; defaults to `0` before the node has run, and unknown `visits.<id>` names fail validation)
- Supported operators: `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`, `in`, parentheses

Prompt templates support `{{...}}` interpolation:
- `{{input.task}}` — field from `--input-json` or `--input-file`
- `{{steps.<id>.outputText}}` — full text output of a completed step
- `{{steps.<id>.data}}` — structured JSON output of a step
- `{{pack.resources}}` / `{{pack.name}}` — path to `packs/<name>/resources` and pack name for pack-scoped flows (available across `check`, `agent`, and `synthesize` nodes, including across `retry`, `resume`, and `fork`)

---

## 6. Handy CLI Utilities

```bash
# Validate all flows, lenses, and config (including AST disconnect warnings)
simpleflow validate

# Canonicalize and format a .sf file in place
simpleflow format path/to/flow.sf --write

# Export a self-contained .sf file with referenced Lenses bundled inline (fails fast if any lens is missing;
# note that external `{{pack.resources}}` scripts remain external pack assets), or inspect a single Lens
simpleflow export --flow diff-review-gate --bundle-lenses
simpleflow export --lens abstraction-level-check

# Run a single atomic primitive without writing a .sf file
simpleflow call agent --readonly --prompt "Summarize public exports in packages/core"
```
