# Getting Started with SimpleFlow

> **Document class**: Fact (external user onboarding guide).

This guide walks through installing SimpleFlow, verifying your local coding agents, running your first safe read-only review, triaging a Human Gate, and using the visual multi-project Studio.

---

## 1. Prerequisites & Installation

SimpleFlow supports **Linux** and **macOS** (Windows via **WSL**) and requires **Node.js 22+** (`>= 22.14.0`).

**Option A — Prebuilt Release Archive (no `pnpm` required):**

Download `simpleflow-v0.3.0.tar.gz` from GitHub Releases, unpack it to a permanent directory (e.g. `~/.local/share/simpleflow-v0.3.0`), and run `./install.sh`.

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

SimpleFlow is a pure coding-agent CLI orchestrator supporting six real CLI drivers (`claude`, `codex`, `pi`, `antigravity` via `agy`, `dsh` as the default DeepSeek Harness, and `qwen` for Qwen Code) plus deterministic `mock`:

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
  dsh:
    tier: cli
    kind: dsh
    model: deepseek-v4-pro
    # For an OpenAI-compatible intranet gateway (e.g. new-api /v1), route via --patch + provider/model:
    # model: intranet/deepseek-v4-pro
    # extraArgs: ["--patch", "/path/to/dsh-gateway.yml"]
  qwen:
    tier: cli
    kind: qwen
    # Uses Qwen Code's ~/.qwen/settings.json default model/provider unless overridden:
    # model: qwen-coder
    # extraArgs: ["--reasoning-effort", "high"]
```

### DeepSeek Harness (`dsh`) Setup & Intranet Gateway

`dsh` (`@deepseek-ai/dsh`) is the default harness for DeepSeek models and requires **Node.js `>= 24.22.3`** on your `PATH`. SimpleFlow boots `dsh --profile headless --json`, which reads `DEEPSEEK_API_KEY` (and optional `DEEPSEEK_BASE_URL`) directly from the launching environment—no DeepSeek account login required.

- **Default DeepSeek API / DeepSeek-compatible proxy (`deepseek-official`)**: Export `DEEPSEEK_API_KEY` (and `DEEPSEEK_BASE_URL` if using an internal DeepSeek proxy) and optionally set `model: deepseek-v4-pro` or `model: deepseek-flash` in `config.yaml`.
- **OpenAI-compatible intranet gateway (e.g., `new-api` `/v1`)**: Create a small YAML patch file (e.g., `~/.simpleflow/dsh-gateway.yml`) and pass it via `extraArgs: ["--patch", "/path/to/dsh-gateway.yml"]` together with `model: "intranet/<model-id>"`. SimpleFlow automatically places user `--patch` flags in launcher position (after `--profile headless`, before `--json`) and overlays its own per-call temporary `--patch` (cleaned up in `finally`, never mutating `$DSH_HOME/profiles/headless/cordis.patch.yml`):

```yaml
# ~/.simpleflow/dsh-gateway.yml
- id: llm-pi-ai
  config:
    providers:
      intranet:
        api: openai-completions
        baseURL: http://your-intranet-gateway/v1
        apiKeyEnv: DEEPSEEK_API_KEY
        models:
          - id: deepseek-v4-pro
            name: DeepSeek-V4-Pro
```

### Qwen Code (`qwen`) Setup

`qwen` (Qwen Code CLI) runs non-interactively via `qwen -p --output-format stream-json`, reading prompts from `stdin` and delegating authentication and provider/model routing to `~/.qwen/settings.json` (or explicit `--model` / `--reasoning-effort` / `--thinking` flags in `config.yaml`).

- **`access=none`**: Hard zero-tool mode (`--tools "" --strict-mcp-config`, verified `tools=[]`), suitable for pure `synthesize` nodes.
- **`access=readonly`**: Best-effort read-only inspection (`--tools Read,Glob,Grep,Bash --allowed-tools Read,Glob,Grep,Bash --strict-mcp-config` + read-only prompt constraint).
- **`access=write`**: Non-interactive workspace editing (`--permission-mode bypass_permissions` by default, or caller-supplied `writeArgs`). Supports native `--resume` and `--fork-session`.

> **Note on `synthesize` and `readonly` access**: `synthesize` defaults to `access=none` (zero-tool mode). `claude` (`tools=[]` via `--tools "" --strict-mcp-config`), `qwen` (`tools=[]` via `--tools "" --strict-mcp-config`), and `dsh` (`--permission-mode read-only --approval-policy never` plus a temporary `--patch` disabling all 15 tool plugins) enforce hard zero-tool mode; `pi` (`--no-tools`) and `antigravity` (`--settings` denying all tools) also support `access=none`; `codex` rejects `access=none`, so pair `codex` with `claude` / `qwen` / `dsh` / `pi` / `antigravity` as `defaultDecisionProvider` or set `access=readonly` on the `synthesize` node. In `readonly` mode, `codex` uses its native OS Landlock sandbox (`-s read-only`), which mounts **both the workspace and `/tmp` read-only** (`EROFS`), while `claude` (`Read,Glob,Grep,Bash` + `--strict-mcp-config`), `qwen` (`Read,Glob,Grep,Bash` via `--tools`/`--allowed-tools` + `--strict-mcp-config`), `pi` (`--tools read,bash,grep,find,ls`), `antigravity` (`--settings` allowing `read_file,command` and denying `write_file,edit_file`), and `dsh` (`--permission-mode read-only --approval-policy never`) enforce read-only boundaries with an explicit `/tmp`-only workspace constraint.

> **Environment variables**: Override CLI binary paths via `CLAUDE_BIN`, `CODEX_BIN`, `PI_BIN`, `AGY_BIN`, `DSH_BIN`, or `QWEN_BIN`. Each CLI manages its own authentication—SimpleFlow never stores raw API keys in `config.yaml`.

---

## 3. Run Your First Safe Read-Only Workflow

Start with `diff-review-gate` (or gate-free `headless-diff-review` if you want an immediate exit-`0` summary), which runs 3 independent **read-only** review lenses (`rev_arch`, `rev_contract`, `rev_reliability`), deduplicates findings into `actionable`, `tradeoffs`, and `scopeRisks` via zero-tool synthesis (`access=none`), and pauses at a Human Gate:

```bash
cd /path/to/any-git-repo
simpleflow run --flow diff-review-gate --input-json '{"task":"Review changes in src/auth/ and tests/auth.test.ts"}'
```

> **Tip for `readonly` reviews**: Align each provider's review prompt with its verified sandbox reality—on `codex` (`-s read-only`, where `/tmp` is also read-only), favor diff-anchored static call-chain/state-machine analysis and zero-disk in-memory probes over disk-writing test runners (`pytest`, temp files); on `claude`, run single bounded synchronous commands with explicit timeouts (avoid custom background `while`/`sleep` Bash polling loops); on `antigravity`, pair targeted lightweight dynamic runtime probes with an explicit conciseness budget (`<= 15-20 KB`, evidence-only with `file:line`). Use `--inject-file <path>` (repeatable) to pass external context files to `simpleflow run` or `simpleflow call`.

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
  pack.yaml    # Optional pack metadata manifest
  flows/       # Pack-scoped .sf workflows
  lenses/      # Pack-scoped .yaml Lenses (auto-resolved when linting or running pack flows directly)
  resources/   # Optional helper scripts/assets referenced via {{pack.resources}}
```

Run `simpleflow lint --all` to statically verify `check` node `sha256` integrity, `{{pack.resources}}` resolution, and `CHECK_UNGUARDED_OUTGOING` guards. For a complete, runnable example combining front preflight fact extraction, 3-role blind read-only audit, zero-tool JSON synthesis, and tail deterministic report validation/rendering, see [Release Readiness Audit Pack](../../examples/packs/release-readiness-audit/README.md). To try built-in `check`-gated loops out of the box, run `simpleflow run --flow check-fix-review-gate --input-json '{"task":"..."}'` (with Human Gate) or `simpleflow run --flow autonomous-deliver-converge --input-json '{"task":"..."}'` (autonomous headless convergence; adapt `check_gate` `cmd` and providers to your environment).

---

## 5. Install the Frontend Agent Skill

If you primarily work inside Claude Code, Codex, Antigravity (`agy`), or another agent that supports `SKILL.md`, install the bundled `simpleflow-orchestrator` skill:

```bash
simpleflow skill install --target claude
# or:
simpleflow skill install --target antigravity   # alias: agy (~/.gemini/config/skills/)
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
