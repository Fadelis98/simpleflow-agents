# SimpleFlow

**Macro session-level workflow orchestrator and reusable engineering Lens system for long-horizon coding agents.**

[English](README.md) | [简体中文](README.zh-CN.md) · [Getting Started](docs/guides/getting-started.md) · [`.sf` DSL Guide](docs/guides/sf-dsl.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

---

## Why SimpleFlow?

Modern coding agents (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`) already run strong internal autonomy loops. **SimpleFlow wraps outside those sessions** to handle what a single session structurally cannot do on its own:

- **Cross-vendor & clean-room review**: hand off work to fresh, independent sessions across pure-CLI coding agent providers (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`, plus deterministic `mock`)—including zero-tool (`access=none`) synthesis.
- **Reusable engineering Lenses**: inject durable engineering heuristics (architecture boundaries, test value curation, fail-fast root causes, tradeoff-over-patching) at every stage handoff—and promote useful human gate notes into new reusable Lenses.
- **Explicit data flow & access guardrails**: separate control edges (`->`) from read-only context edges (`~>`), enforce node-level `access=none|readonly|write` (`codex` OS sandbox read-only; `claude`/`dsh`/`qwen` hard zero-tool `none`; `claude`/`pi`/`antigravity`/`dsh`/`qwen` CLI tool/permission flags + best-effort readonly constraints), and prevent review creep with cumulative multi-round `gateHistory`.
- **Dual interface (Headless CLI + Visual Studio)**: run headlessly from scripts or frontend coding agents (`SKILL.md`), or inspect live streams and triage Human Gates across multiple repositories in the local React Flow Studio.

```sf
# Simplified example (see presets/flows/diff-review-gate.sf for the full 3-lens starter flow)
flow diff-review-gate "Read-Only Multi-Lens Diff Review -> Gate"

node rev_arch        agent readonly lenses=[abstraction-level-check, long-term-health] "Review target changes for architectural boundaries."
node rev_reliability agent readonly lenses=[root-cause-and-fail-fast, test-value-curation] "Review target changes for reliability and test value."
node synth           synthesize from=[rev_arch, rev_reliability] access=none "Deduplicate findings into actionable/tradeoffs/scopeRisks."
node human_gate      gate review=synth actions=[approve, re_review, abort] "Triage findings and decide next step."

[rev_arch, rev_reliability] -> synth -> human_gate
human_gate -> [rev_arch, rev_reliability] when="steps.human_gate.action == 're_review'" max=2
human_gate ~> [rev_arch, rev_reliability, synth]
```

---

## Quick Install

Supported platforms: **Linux** and **macOS** (Windows via **WSL**). Requires **Node.js 22+** (`>= 22.14.0`).

### Option A: Prebuilt Release Archive (No `pnpm` or build step required)

Download `simpleflow-v0.3.0.tar.gz` from [GitHub Releases](https://github.com/Fadelis98/simpleflow-agents/releases), extract it to a stable location (e.g. `~/.local/share/simpleflow`), and install shims:

```bash
tar -xzf simpleflow-v0.3.0.tar.gz -C ~/.local/share/
cd ~/.local/share/simpleflow-v0.3.0
./install.sh
```

### Option B: Build & Install from Source

Requires `pnpm` (or `corepack enable`). Note that source-installed shims point to the cloned checkout, so keep the repository directory in place:

```bash
git clone https://github.com/Fadelis98/simpleflow-agents.git
cd simpleflow-agents
./scripts/install.sh
```

Both installers place managed `simpleflow` and `simpleflow-server` shims into `~/.local/bin` (override with `--bin-dir <dir>` or remove safely with `--uninstall`).

> Prefer running without installing shims? Run `pnpm install --frozen-lockfile && pnpm run build`, then use `node packages/cli/dist/index.js <command>`.

---

## 3 Ways to Get Started

### 1. Try in 60 Seconds (Zero API Keys — Mock Mode)

Out of the box, SimpleFlow defaults to the deterministic `mock` provider so you can experience the full `run -> Human Gate -> resume` loop and Web Studio immediately:

```bash
# Run a read-only multi-lens review workflow in mock mode
simpleflow run --flow diff-review-gate --input-json '{"task":"Smoke test SimpleFlow"}'

# Or launch the local Visual Studio & Multi-Project Control Server
simpleflow ui --open
# Opens http://127.0.0.1:4310 (serves both the React Flow Studio and HTTP/SSE API)
```

### 2. Connect Your Real Coding Agents (`claude` / `codex` / `pi` / `antigravity` / `dsh` / `qwen`)

```bash
# 1. Inspect detected coding agent CLIs (claude/codex/pi/agy/dsh/qwen), presets, and Studio build
simpleflow doctor

# 2. Write global default config (~/.simpleflow/config.yaml) from detected providers
simpleflow init --global

# 3. Run a zero-risk, read-only multi-lens review on any git repository
cd /path/to/your-repo
simpleflow run --flow diff-review-gate --input-json '{"task":"Review current branch changes"}'
```

When a workflow pauses at a `gate`, `simpleflow run` exits with code **`20`** (`WAITING_HUMAN`). Triage it either in **Web Studio** (`simpleflow ui`) or from the CLI:

```bash
simpleflow resume <run_id> --decision-json '{"action":"approve","humanNote":"Ship it."}'
```

### 3. Let Your Everyday Coding Agent Orchestrate SimpleFlow (Agent Skill)

SimpleFlow ships an orchestrator skill ([skills/simpleflow-orchestrator/SKILL.md](skills/simpleflow-orchestrator/SKILL.md)) so Claude Code, Codex, Antigravity (`agy`), or other skill-enabled agents can design `.sf` graphs, run them headlessly, monitor progress cleanly, and pause to ask you at every Human Gate (never self-approving):

```bash
# Default on-demand (non-intrusive): activates only when you ask for SimpleFlow
simpleflow skill install --target claude

# Proactive mode: proactively orchestrates complex multi-stage reviews, loops,
# and external coding-agent delegation via SimpleFlow
simpleflow skill install --target claude --mode proactive --force

# Or for Antigravity (~/.gemini/config/skills/..., alias: agy), Codex (~/.codex/skills/...),
# or project-level .agents/skills/
simpleflow skill install --target antigravity
simpleflow skill install --target codex
simpleflow skill install --target agents --project
```

---

## Built-in Presets

### Starter & Exemplar Flows (`presets/flows/`)

10 curated best-practice exemplars organized into **3 invocation tiers** (adapt `provider=` assignments and `check` commands to your local setup; inspect any source with `simpleflow export --flow <id>`):

| Tier | Flow ID | Providers | Description |
| :--- | :--- | :--- | :--- |
| **Tier 1: Headless Review (`exit 0`)** | `pr-cross-vendor-review` | `antigravity + codex + claude` | 3-vendor clean-room PR review with intentional high-risk axis overlap -> zero-tool `synth` |
| **Tier 1: Headless Review (`exit 0`)** | `pr-deep-review-with-elevation` | Default providers | 4 parallel runtime-perspective read-only branches -> read-only architectural elevation (`arch_elevation`) -> zero-tool `synth` |
| **Tier 1: Headless Review (`exit 0`)** | `pr-delta-reverify` | `codex + claude` | Fast strict delta re-verification auditing prior blocker closure + delta-only regressions -> `synth` |
| **Tier 1: Headless Review (`exit 0`)** | `doc-design-review` | `antigravity + codex -> claude` | 2+1 cross-vendor review for RFCs, architecture drafts, specs, docs, skills, and workflows |
| **Tier 1: Headless Review (`exit 0`)** | `headless-diff-review` | Default providers | Single-CLI & `mock`-ready 3-lens read-only review -> zero-tool `SynthesizeResult` (no gate, exits `0`) |
| **Tier 2: Autonomous (`exit 0`)** | `autonomous-deliver-converge` | `antigravity + codex + claude` | Implement -> deterministic `check` fix loop -> 3-vendor review -> bounded auto-fix -> explicit non-silent closeout report |
| **Tier 3: Human Gate (`exit 20`)** | `diff-review-gate` | Default providers | **Primitive A**: 3-lens parallel read-only diff review -> zero-tool synthesis -> Human Gate (`approve` / `re_review` / `abort`) |
| **Tier 3: Human Gate (`exit 20`)** | `investigate-decide-gate` | `antigravity + codex + claude` | **Primitive B**: neutral `frame` -> 3-vendor multi-lens decision review via `frame ~>` -> Decision Gate |
| **Tier 3: Human Gate (`exit 20`)** | `check-fix-review-gate` | Default providers | **Primitive C Flagship**: implement -> deterministic `check` fix loop -> 3-lens clean-room review -> Human Gate & delta revision |
| **Tier 3: Human Gate (`exit 20`)** | `pr-convergence-fix` | `antigravity + codex + claude` | **Read-Only First + Write-on-Demand**: 3-vendor PR audit -> Triage Gate -> optional targeted residual fix -> re-review |

### Built-in Engineering Lenses (`presets/lenses/`)

19 curated generic engineering Lenses in 4 groups (with English canonical prompts + `zh-CN` metadata; run `simpleflow list lenses` to inspect all):
- **Architecture, Design & Boundaries (6)**: `abstraction-level-check`, `contract-drift-and-boundary-check`, `mechanism-over-prompt`, `long-term-health`, `premise-and-overfitting-check`, `architectural-elevation-and-anti-patch-stacking`
- **Reliability, Verification & Evidence (6)**: `root-cause-and-fail-fast`, `spec-completeness-audit`, `test-value-curation`, `evidence-and-provenance-honesty`, `observable-verification-and-negative-control`, `runtime-perspective-and-wiring-audit`
- **Governance, Restraint & Convergence (5)**: `trust-boundary-and-restraint`, `merge-closure-audit`, `delta-closure-discipline`, `rollout-cutover-and-reversibility`, `reader-perspective-and-clean-room-docs`
- **Synthesis & Decision Triage (2)**: `tradeoff-over-patching`, `signal-and-impact-calibration`

### Official Example Pack (`examples/packs/release-readiness-audit/`)

Explore [Release Readiness Audit Pack](examples/packs/release-readiness-audit/README.md) for a complete, runnable directory pack demonstrating the **double-ended deterministic `check` sandwich** (`preflight_facts.py` -> 3-role blind read-only audit -> zero-tool JSON synthesis -> `render_report.py` strict validation & `audit_report.json`/`audit_report.md` rendering) and parameterized single-flow multi-vendor switching (`--provider mock`, single-CLI, or multi-vendor).

Assets resolve in 3 tiers (**presets < `~/.simpleflow` global < `<repo>/.simpleflow` project**), including optional lightweight directory packs (`packs/<pack-name>/{flows,lenses,resources}/`, filterable via `simpleflow list --pack <name>` and checked via `simpleflow lint --all`). SimpleFlow graphs compose 4 orthogonal node kinds: `agent`, `synthesize`, `check`, and `gate`.

---

## Documentation

- **User Guides**
  - [Getting Started Guide](docs/guides/getting-started.md) — Install, configure providers, run your first review, triage gates, and manage multi-project workspaces
  - [`.sf` Workflow DSL Reference](docs/guides/sf-dsl.md) — Nodes (`agent`/`synthesize`/`check`/`gate`), `->` vs `~>` edges, `access` levels, session modes, lenses, and templating
  - [Frontend Agent Skill](skills/simpleflow-orchestrator/SKILL.md) — Closed-loop SOP for agent-driven orchestration
  - [Workflow Design & Provider Harness Guide](skills/simpleflow-orchestrator/references/workflow-design.md) — Node boundaries, 3-tier presets, and verified provider sandbox/harness guidance
- **Architecture & Governance**
  - [Contributing Guide](CONTRIBUTING.md) — Dev environment, architecture linter, and unified verification gate
  - [Security Policy](SECURITY.md) — Fail-closed access enforcement (`none`/`readonly`/`write`) and credential handling
  - [Changelog](CHANGELOG.md) — Release notes
  - [Architecture Design](docs/DESIGN.md) & [ADRs](docs/adr/README.md)

## License

[MIT](LICENSE)
