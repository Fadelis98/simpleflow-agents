# Getting Started with SimpleFlow

> **Document class**: Fact (external user onboarding guide).

This guide walks through installing SimpleFlow, verifying your local coding agents, running your first safe read-only review, triaging a Human Gate, and using the visual multi-project Studio.

---

## 1. Prerequisites & Installation

SimpleFlow supports **Linux** and **macOS** (Windows via **WSL**) and requires **Node.js 22+** (`>= 22.14.0`).

**Option A — Prebuilt Release Archive (no `pnpm` required):**

Download `simpleflow-v0.1.0.tar.gz` from GitHub Releases, unpack it to a permanent directory (e.g. `~/.local/share/simpleflow-v0.1.0`), and run `./install.sh`.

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

SimpleFlow supports two provider tiers:
- **Tier 1 — Coding Agent CLIs** (`claude`, `codex`, `pi`, plus deterministic `mock`): used for `agent` and `probe` sessions inside your repository.
- **Tier 2 — Lightweight Decision APIs** (`anthropic`, `openai`, `gemini`, `deepseek`): ideal for stateless `synthesize` and structured extraction steps.

Run `simpleflow doctor` to see what is already detected on your machine:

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
defaultDecisionProvider: anthropic
providers:
  claude:
    tier: cli
    kind: claude
    model: claude-sonnet-4-20250514
    writeArgs: []
  codex:
    tier: cli
    kind: codex
  anthropic:
    tier: api
    kind: anthropic
    apiKeyEnv: ANTHROPIC_API_KEY
    model: claude-sonnet-4-20250514
```

> **Note on `codex` / `pi` and `synthesize`**: `synthesize` defaults to `access=none` (no workspace tools). Both `codex` and `pi` reject `access=none`, so pair them with either a Tier 2 API provider (via `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, or `DEEPSEEK_API_KEY`) or `claude` as `defaultDecisionProvider`, or override `access=readonly` on the `synthesize` node. Note also that `readonly` is CLI/sandbox-enforced for `claude` and `codex`, and best-effort (advisory) for `pi`.

> **Environment variables**: SimpleFlow does **not** auto-load `.env` files. Export API keys in your shell profile (or run `set -a && source .env && set +a` after copying [.env.example](../../.env.example)), and never put raw keys in `config.yaml`.

---

## 3. Run Your First Safe Read-Only Workflow

Start with `diff-review-gate`, which runs 3 independent **read-only** review lenses (`rev_arch`, `rev_health`, `rev_spec`), deduplicates findings into `actionable`, `tradeoffs`, and `scopeRisks`, and pauses at a Human Gate (`claude` and `codex` enforce read-only isolation at the CLI/sandbox level; `pi` is best-effort):

```bash
cd /path/to/any-git-repo
simpleflow run --flow diff-review-gate --input-json '{"task":"Review changes in src/auth/ and tests/auth.test.ts"}'
```

> **Tip for `claude` readonly reviews**: In `readonly` mode, `claude` restricts tools strictly to `Read,Glob,Grep` (no shell `git` execution). Mention key changed files or modules in `input.task`—or assign one reviewer to `codex` (`-s read-only`, which can run `git diff`) for cross-vendor coverage.

While running, SimpleFlow streams normalized live progress (`[Tool]`, `[Cmd]`, `[Thinking]`) to `stderr`. You can also monitor any active run from another terminal:

```bash
simpleflow status
simpleflow inspect <run_id> --summary --compact-gate
```

### Triage the Human Gate

When the workflow reaches `human_gate`, the CLI exits with status code **`20`** (`WAITING_HUMAN`) and prints the run ID and synthesized review summary.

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
