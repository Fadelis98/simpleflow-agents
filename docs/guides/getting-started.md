# Getting Started with SimpleFlow

> **Document class**: Fact (external user onboarding guide).

This guide walks through installing SimpleFlow, verifying your local coding agents, running your first safe read-only review, triaging a Human Gate, and using the visual multi-project Studio.

---

## 1. Prerequisites & Installation

SimpleFlow supports **Linux** and **macOS** (Windows via **WSL**) and requires **Node.js 22+** (`>= 22.14.0`).

**Option A — Prebuilt Release Archive (no `pnpm` required):**

Download `simpleflow-v0.2.0.tar.gz` from GitHub Releases, unpack it to a permanent directory (e.g. `~/.local/share/simpleflow-v0.2.0`), and run `./install.sh`.

**Option B — From Source (requires `pnpm`):**

```bash
git clone https://github.com/Fadelis98/simpleflow-agents.git
cd simpleflow-agents
./scripts/install.sh
```

What `./scripts/install.sh` does:
1. Checks Node.js (`>= 22.14.0`) and `pnpm`.
2. Runs `pnpm install --frozen-lockfile && pnpm run build`.
3. Installs managed executable shims `simpleflow` and `simpleflow-server` into `~/.local/bin` (customizable via `--bin-dir <path>`; keep the clone directory in place when using source shims).

Verify installation:

```bash
simpleflow --help
simpleflow doctor
```

---

## 2. Configure Providers (`doctor` & `init`)

SimpleFlow is a pure coding-agent CLI orchestrator supporting four real CLI drivers (`claude`, `codex`, `pi`, `antigravity` via `agy`) plus deterministic `mock`:

Run `simpleflow doctor` to see which coding agent CLIs are detected on your machine:

```bash
simpleflow doctor
```

Then generate your global default config at `~/.simpleflow/config.yaml`:

```bash
simpleflow init --global
```

You can also customize providers explicitly in `~/.simpleflow/config.yaml` (global) or `<repo>/.simpleflow/config.yaml` (project override):

```yaml
defaultCodingProvider: claude
defaultDecisionProvider: claude
providers:
  claude:
    tier: cli
    kind: claude
    model: claude-sonnet-4-20250514
    writeArgs: []
  codex:
    tier: cli
    kind: codex
  pi:
    tier: cli
    kind: pi
  antigravity:
    tier: cli
    kind: antigravity
    bin: agy
```

> **Note on `synthesize` and `readonly` access**: `synthesize` defaults to `access=none` (zero-tool mode, supported by `claude` via `--tools ""`, `pi` via `--no-tools`, and `antigravity` via `--settings` denying all tools). `codex` rejects `access=none`, so pair `codex` with `claude`/`pi`/`antigravity` as `defaultDecisionProvider` or set `access=readonly` on the `synthesize` node. In `readonly` mode, `codex` uses its native OS sandbox (`-s read-only`), while `claude` (`Read,Glob,Grep,Bash` + `--strict-mcp-config`), `pi` (`--tools read,bash,grep,find,ls`), and `antigravity` (`--settings` allowing `read_file,command` and denying `write_file,edit_file`) enforce best-effort read-only boundaries with an explicit `/tmp`-only workspace constraint.

> **Environment variables**: Override CLI binary paths via `CLAUDE_BIN`, `CODEX_BIN`, `PI_BIN`, or `AGY_BIN`. Each CLI manages its own authentication—SimpleFlow never stores raw API keys in `config.yaml`.

---

## 3. Run Your First Safe Read-Only Workflow

Start with `diff-review-gate` (or gate-free `headless-diff-review` if you want an immediate exit-`0` summary), which runs 3 independent **read-only** review lenses (`rev_arch`, `rev_contract`, `rev_reliability`), deduplicates findings into `actionable`, `tradeoffs`, and `scopeRisks` via zero-tool synthesis (`access=none`), and pauses at a Human Gate:

```bash
cd /path/to/any-git-repo
simpleflow run --flow diff-review-gate --input-json '{"task":"Review changes in src/auth/ and tests/auth.test.ts"}'
```

> **Tip for `readonly` reviews**: `codex` runs under `-s read-only`, while `claude` (`Read,Glob,Grep,Bash` + `--strict-mcp-config`), `pi` (`read,bash,grep,find,ls`), and `antigravity` (`--settings` allowing `read_file,command` and denying `write_file,edit_file`) run best-effort read-only reviews and can execute read-only inspection commands (such as `git diff` / `git status`) without modifying workspace files. Use `--inject-file <path>` (repeatable) to pass external context files to `simpleflow run` or `simpleflow call`.

While running, SimpleFlow streams normalized live progress (`[Tool]`, `[Cmd]`, `[Thinking]`) to `stderr`. You can also monitor any active run from another terminal:

```bash
simpleflow status
simpleflow inspect <run_id> --summary --compact-gate
```

### Triage the Human Gate (Standalone or Bot-Brokered)

When a Tier 3 workflow reaches a `gate`, the CLI exits with status code **`20`** (`WAITING_HUMAN`) and prints the run ID and synthesized review summary. A `gate` is a pausable **Decision Checkpoint**: standalone users can triage directly via CLI or `simpleflow ui`, and when a coding agent or bot drives a gated flow, the agent reads `pendingGate`, aligns with the human in plain language, and resumes the exact same run via `simpleflow resume`.

Resume from the CLI:

```bash
simpleflow resume <run_id> \
  --decision-json '{"action":"approve","selectedItemIds":["F1"],"humanNote":"Track F1 in follow-up PR."}'
```

Or save a great ad-hoc note directly as a reusable Lens for future runs:

```bash
simpleflow resume <run_id> --decision-json '{
  "action": "re_review",
  "humanNote": "Verify all public CLI flags have unit tests and appear in --help.",
  "saveNoteAsLens": {
    "id": "cli-flag-parity",
    "name": "CLI Flag Parity Check",
    "tags": ["cli", "review"]
  }
}'
```

---

## 4. Launch the Visual Studio & Multi-Project Control Plane

Start the local server and React Flow Studio with a single command:

```bash
simpleflow ui --open
```

By default, SimpleFlow binds strictly to `127.0.0.1:4310`. From the Studio you can:
- Switch between registered project workspaces (`~/.simpleflow/workspaces.json`) and view runs across repositories.
- Visually edit `.sf` graphs (including dashed `~>` context edges and per-node `access` permissions) with live bi-directional `.sf` script sync.
- Watch live normalized agent step streams over SSE and triage Human Gate findings via interactive checklists.
- Browse and edit 3-tier Lenses (`presets < global < project`).

### Directory Packs & Deterministic `check` Flows

Alongside standalone `.sf` files, SimpleFlow supports lightweight directory packs under `~/.simpleflow/packs/<name>/` or `<repo>/.simpleflow/packs/<name>/`:

```text
packs/<name>/
  flows/       # Pack-scoped .sf workflows
  lenses/      # Pack-scoped .md Lenses
  resources/   # Optional helper scripts/assets referenced via {{pack.resources}}
```

Run `simpleflow lint --all` to statically verify `check` node `sha256` integrity, `{{pack.resources}}` resolution, and `CHECK_UNGUARDED_OUTGOING` guards. To try a `check`-gated implement/fix/review loop out of the box, run `simpleflow run --flow check-fix-review-gate --input-json '{"task":"..."}'` (with Human Gate) or `simpleflow run --flow autonomous-deliver-converge --input-json '{"task":"..."}'` (autonomous headless convergence; adapt `check_gate` `cmd` and providers to your environment).

---

## 5. Install the Frontend Agent Skill

If you primarily work inside Claude Code, Codex, or another agent that supports `SKILL.md`, install the bundled `simpleflow-orchestrator` skill:

```bash
simpleflow skill install --target claude
# or:
simpleflow skill install --target codex
simpleflow skill install --target agents --project
```

Once installed, you can ask your coding agent directly in natural language:
> *"Use SimpleFlow to run a read-only cross-vendor review on my current diff, then stop at the Human Gate and summarize the findings for me."*

---

## Next Steps

- Learn the full workflow language in [`.sf` Workflow DSL Reference](sf-dsl.md).
- Explore built-in presets with `simpleflow list flows` and `simpleflow list lenses`.
- Inspect or recover failed branches with `simpleflow retry <run_id> --dry-run`.
