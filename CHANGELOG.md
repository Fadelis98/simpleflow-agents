# Changelog

All notable changes to SimpleFlow are documented in this file.

## [0.3.0] - 2026-12-28

Expanded pure-CLI provider support (**6 verified CLI drivers**), hardened CLI argument/stdin boundaries, **10 built-in Preset Flows & 19 Engineering Lenses**, and a runnable **Official Example Pack** demonstrating the double-ended deterministic `check` sandwich pattern.

### Added
- **DeepSeek Harness (`dsh`) CLI Provider**:
  - Added `DshCliDriver` (`@deepseek-ai/dsh`, `--profile headless --json`, `DSH_BIN` override) supporting `DEEPSEEK_API_KEY`, optional `DEEPSEEK_BASE_URL`, and OpenAI-compatible gateway routing via `--patch <gateway.yml>` + `model: "<provider>/<model>"`.
  - Enforced hard zero-tool `access=none` via per-call temporary `--patch` disabling all 15 tool plugins (cleaned up in `finally` without mutating `$DSH_HOME`), `access=readonly` via `--permission-mode read-only --approval-policy never`, `access=write` via `--permission-mode workspace-write --approval-policy never`, native `resume` (`--session-id`), stream normalization, and `doctor`/`init` integration.
- **Qwen Code (`qwen`) CLI Provider**:
  - Added `QwenCliDriver` (`qwen -p --output-format stream-json`, `QWEN_BIN` override) reading prompts from `stdin` and delegating auth/model routing to `~/.qwen/settings.json` or explicit config flags.
  - Enforced hard zero-tool `access=none` (`--tools "" --strict-mcp-config`), `access=readonly` (`Read,Glob,Grep,Bash` + `--strict-mcp-config`), `access=write` (`--permission-mode bypass_permissions` or `writeArgs`), native `resume` (`--resume`) and `fork` (`--fork-session`), stream normalization, and `doctor`/`init` integration.
- **Native Antigravity (`antigravity` / `agy`) Skill Install Target**:
  - Added `--target antigravity` (alias `agy`) to `simpleflow skill install`, resolving global installs to `~/.gemini/config/skills/simpleflow-orchestrator/` and `--project` installs to `<cwd>/.agents/skills/simpleflow-orchestrator/`.
- **New Built-in Tier-1 Preset Flow & 3 New Engineering Lenses (10 Presets, 19 Lenses)**:
  - Added **`pr-deep-review-with-elevation`** (`presets/flows/pr-deep-review-with-elevation.sf`): 4 parallel read-only runtime-perspective branches (Production Assembly & Config Wiring, Lifecycle & Fault Paths, Boundary Inputs & Caller Ergonomics, Boundedness & Silent-Degradation Observability) with explicit `<= 12-15 KB` budgets and `evidence_basis` -> read-only **Architectural Elevation & Anti-Patch-Stacking** (`arch_elevation`) clustering structural root causes and verifying caller blast radius -> zero-tool `synthesize` (`access=none`).
  - Added **`reader-perspective-and-clean-room-docs`**: zero-background external reader & clean-room blind-walkthrough documentation audit Lens.
  - Added **`runtime-perspective-and-wiring-audit`**: production assembly, config wiring, lifecycle fault paths, boundary ergonomics, and boundedness/silent-degradation observability Lens.
  - Added **`architectural-elevation-and-anti-patch-stacking`**: cross-branch structural root-cause clustering, caller blast-radius verification, local patch vs minimal architectural constraint contrast, and permanent invariant test Lens.
- **Official Example Pack: `examples/packs/release-readiness-audit/`**:
  - Self-contained, runnable pack (`pack.yaml`, `README.md`, single parameterized `.sf` flow, 4 pack-local lenses, and 2 Python 3 stdlib-only scripts) demonstrating the **double-ended deterministic `check` sandwich** (`preflight_facts.py` -> 3-role blind read-only audit -> zero-tool `synthesize` JSON -> `render_report.py` strict fail-closed schema validation & deterministic `audit_report.json` + `audit_report.md` rendering) and clean CLI provider switching (`--provider` / `--decision-provider`) across `mock`, single-CLI, and multi-vendor runs without duplicating `.sf` files.
  - Added flow-aware pack-lens resolution (`loadLensesForFlow`) wired across `run`, `lint`, `validate`, CLI `export`, and server export so flows loaded from any `packs/<name>/flows/*.sf` directory automatically resolve their own sibling `lenses/*.yaml` ahead of presets and unrelated installed packs (while standalone global/project `lenses/` remain deliberate overrides), and made `bundleFlowWithLenses` fail fast on missing referenced lenses.

### Improved & Fixed
- **CLI Fail-Fast Argument Validation & Stdin Prompt Piping**:
  - Added strict per-command option/positional specs (`COMMAND_SPECS`) across CLI subcommands and server flags so unknown flags or stray positionals fail fast with clear diagnostics instead of being silently ignored.
  - Switched all CLI provider drivers to pipe prompts over `stdin` rather than command-line `argv`, eliminating `E2BIG` errors on large diffs, injected context files, and multi-lens prompts.
- **Multi-Vendor Review Prompt & Sandbox Calibration**:
  - Tuned cross-vendor review prompts across presets, guides, and Skill for verified harness/sandbox realities (`codex` Landlock `/tmp` read-only -> diff-anchored static/in-memory probes; `claude` Bash -> single bounded synchronous commands; `antigravity` -> targeted dynamic probes with explicit `<= 15-20 KB` conciseness budget; leaner 2-vendor `pr-delta-reverify`).
- **Contract & Merge-Closure Lens Refinements**:
  - Strengthened `contract-drift-and-boundary-check` (outer-default shadowing, cross-flag/cross-mode conflicts, live `effective_*` runtime readback) and `merge-closure-audit` (orphan file/symbol sweeps and clean-room doc leakage checks), plus synced workflow design guidance for tiered execution and context-isolated documentation passes.

## [0.2.0] - 2026-12-10

Major architecture and workflow convergence release: **4 orthogonal first-class node kinds** (`agent`, `synthesize`, `check`, `gate`), **4 verified pure-CLI drivers** (`claude`, `codex`, `pi`, `antigravity`), **Directory Packs & static linting**, **Web Studio edge routing overhaul**, and **3-Tier 9 Preset Flows + 4-Group 16 Built-in Lenses**.

### Breaking Changes
- **Pure-CLI Orchestrator & Removal of `tier: "api"` ([ADR 0007](docs/adr/0007-pure-cli-drivers-best-effort-readonly-and-packs.md))**:
  - Removed Tier-2 raw HTTP decision API drivers (`anthropic`, `openai`, `gemini`, `deepseek` / `tier: "api"`) in favor of four verified pure-CLI coding agent drivers (`claude`, `codex`, `pi`, `antigravity` via `agy`) plus deterministic `mock`, using native CLI auth and zero-tool (`access=none`) synthesis.
- **Removed `probe` Node Kind & `allow_noop`/`NO_OP:` Protocol ([ADR 0009](docs/adr/0009-remove-probe-node-and-converge-to-four-node-kinds.md))**:
  - Converged `FlowNodeKindSchema` to 4 orthogonal first-class node kinds: `agent`, `synthesize`, `check`, and `gate`.
  - Removed `probe` and `allow_noop`/`noop`/`allowNoop` across `.sf` DSL (`parseFlowScript` rejects `probe` with explicit `agent|synthesize|gate|check` diagnostic), strict JSON flow contracts (`FlowNodeSchema.strict()`), engine, all CLI drivers, SDK (`FlowBuilder.probe` / `SimpleFlowClient.probe`), CLI (`simpleflow call <agent|synthesize>`), Web Studio HUD/Inspector/i18n, and presets.
  - **Legacy Persisted Run Snapshots (Unsupported)**: Pre-ADR-0009 run snapshots containing `probe` or `allow_noop` are not silently migrated; `resume`, `retry`, `fork`, and server run routes fail fast with `LegacyFlowSnapshotError` (`LEGACY_PROBE_SNAPSHOT`, HTTP `422`) referencing ADR 0009. Start a fresh run using the canonical replacement (`agent readonly mode=resume from=[<target>]`).
- **Retired Legacy Preset Flows (`implement-review-gate`, `issue-to-delivery`)**:
  - Replaced `implement-review-gate` with the upgraded ADR 0008 flagship `check-fix-review-gate` (deterministic `check` gate + 3-lens clean-room review + delta-disciplined `revise`) and `autonomous-deliver-converge` (headless autonomous check-review-fix convergence with explicit non-silent closeout).
  - Retired monolithic `issue-to-delivery` in favor of composing `investigate-decide-gate` with `check-fix-review-gate` or `autonomous-deliver-converge`.

### Added & Improved
- **Deterministic `check` Node & Pack Resources ([ADR 0008](docs/adr/0008-deterministic-check-node-and-pack-resources.md))**:
  - Added first-class `check` nodes (`cmd=[...]`, optional `sha256` fail-closed script integrity check, `timeout`, `schema=JsonObject`, `shell: false`, non-policing `SIMPLEFLOW_*` env, structured `ok`/`exitCode`/`outputText`/`data` outputs, and static `CHECK_UNGUARDED_OUTGOING` lint warning).
  - Exposed `ok` and `exitCode` on `step.completed` events, `simpleflow run --json` outputs, CLI progress (`✗ ... FAIL (exit N)`), and Web Studio `RunStepCard`/`RunStreamList` badges, plus `FlowBuilder.check()` / `SimpleFlowClient.check()` SDK parity and step-boundary failure guards.
- **Directory Packs, Static Linting & Single-Step Delegation**:
  - Added lightweight directory packs (`packs/<name>/{flows,lenses,resources}/`) with `{{pack.resources}}` / `{{pack.name}}` interpolation, `SIMPLEFLOW_PACK_RESOURCES`, `simpleflow list --pack <name>`, and full `flowPack`/`flowResourcesDir` persistence across `retry`, `resume`, and `fork`.
  - Added `simpleflow lint [path... | --all]` for static flow/pack/lens/loop/check verification, `simpleflow call <agent|synthesize>` for single-step external agent delegation with session flag validation, and repeatable `--inject-file <path>` on `run` and `call`.
- **4 Verified Pure-CLI Drivers (`claude`, `codex`, `pi`, `antigravity`) & Live-Run Hardening**:
  - Added `AntigravityCliDriver` (`agy`) and real NDJSON stream parsers across all 4 CLI drivers with best-effort `readonly` / `none` enforcement.
  - Updated `CodexCliDriver` (`resolveCodexAccessArgs()`) to pass `-c approval_policy="never"` for non-interactive `readonly`/`write` runs (unless caller overrides approval flags), preventing headless approval stalls and startup warnings.
  - Switched `AntigravityCliDriver` `readonly`/`none` to explicit `--settings` permission policies, added `result.denied_actions` fail-fast diagnostics, and added automatic read-only `<git-common-dir>` mount (`resolveLinkedWorktreeGitReadPaths`) for linked git worktrees.
  - Added shared structured CLI exit error extraction (`formatCliExitError()` / `extractStructuredCliError()`) across all 4 CLI drivers and engine/driver empty-output fail-fast (`verifyDriverResult()`), preventing raw NDJSON-as-text fallback or silent exit-0 degradation on partial multi-vendor failures.
- **3-Tier 9 Preset Flows & 4-Group 16 Built-in Engineering Lenses**:
  - **16 Curated Engineering Lenses (4 Groups)**: Refined all 10 original Lenses and added 6 new Lenses (`trust-boundary-and-restraint`, `premise-and-overfitting-check`, `evidence-and-provenance-honesty`, `delta-closure-discipline`, `observable-verification-and-negative-control`, `rollout-cutover-and-reversibility`) with English canonical prompts, uniform anti-nitpick footers, and Tier-A `zh-CN` metadata.
  - **9 Curated Preset Flows (3 Tiers)**:
    - *Tier 1 Headless Review (`exit 0`)*: `pr-cross-vendor-review` (3-vendor `antigravity + codex + claude`), `pr-delta-reverify`, `doc-design-review`, `headless-diff-review`.
    - *Tier 2 Autonomous Convergence (`exit 0`)*: `autonomous-deliver-converge` (`implement -> check_gate <-> fix_check -> 3-vendor review -> synth -> bounded auto_fix -> closeout_report`), tightened to `visits.synth <= 2` (`max=2`, 1 initial review + up to 2 fix-and-reverify rounds) with `synth ~>` and `auto_fix ~>` incremental closure context feedback.
    - *Tier 3 Human Gates (`exit 20`)*: `diff-review-gate`, `investigate-decide-gate`, `check-fix-review-gate` (upgraded with `revise ~>` revision summary feedback and incremental closure review prompts), and `pr-convergence-fix`.
    - Wired `observable-verification-and-negative-control` into `rev_contract` across all 6 code-review presets (`pr-cross-vendor-review`, `autonomous-deliver-converge`, `check-fix-review-gate`, `diff-review-gate`, `headless-diff-review`, `pr-convergence-fix`), balancing all 3 review branches at 4 Lenses each.
  - **Orchestrator Skill & Guides Sync**: Updated `skills/simpleflow-orchestrator/SKILL.md`, `references/workflow-design.md`, `README.md`, `README.zh-CN.md`, `docs/guides/*`, and Web i18n with the 3 invocation regimes, 16 Lenses, bot-brokered `gate` checkpoint semantics, and preset adaptation guidance.
- **Web Studio Edge Routing & Handle Binding Overhaul**:
  - Repaired `SimpleNode` primary handle binding (`main-out`/`main-in` + `useUpdateNodeInternals`), added `ForwardEdge`, `BackEdge`, pure geometry/label-placement/routing modules, `~> Focus | All | Off` context edge mode, declaration-order-invariant back-edge detection (including entry-less cycles), and `packages/web/test/edgeRouting.test.ts` covering all 9 presets (TB & LR), grouped flows, and `measuredSizes`.
- **Engine, CLI & Server Reliability**:
  - Zero-default `visits.<nodeId>` across expression evaluation, outgoing edge routing, fork resolution, and `resume --dry-run`, plus static AST validation rejecting unknown `visits.<unknown_id>` references.
  - Wired `RunLocator` across `status`/`inspect`/`resume`/`retry` for cross-repo run resolution, hardened `runs-index.jsonl` & test `SIMPLEFLOW_HOME` isolation, and distinguished missing runs (HTTP `404`) from corrupted `state.json` (HTTP `500`, `RUN_STATE_CORRUPT`) and pre-ADR-0009 snapshots (HTTP `422`, `LEGACY_PROBE_SNAPSHOT`).

## [0.1.0] - 2026-12-02

Initial public release of **SimpleFlow**.

### Highlights

- **Graph IR, `.sf` DSL & Dual SDK/CLI**:
  - Plain-text `.sf` workflow language with explicit control edges (`->`) and read-only context edges (`~>`), safe deterministic `when="..."` expressions, bounded loops (`max=N`), static validation (`mode=fork/resume` `from=` enforcement, `SILENT_CONTEXT_DISCONNECT`, `CONTEXT_EDGE_RACE`, `GATE_LOOP_HISTORY_MISSING`, `PARALLEL_WRITE_BATCH`, `INPUT_KEY_*`), and X-ray `--dry-run` previews.
  - Reusable **Lens** injection system with 10 English canonical built-in engineering Lenses (`presets/lenses/` with `zh-CN` i18n display metadata), inline portable `lens` definitions, and Human Gate note promotion (`saveNoteAsLens`).
  - **`3 + 2` Orthogonal Preset Suite**: Primitives `diff-review-gate`, `investigate-decide-gate` (cross-vendor), and `implement-review-gate` (bounded auto-convergence + `probe` loop); Composites `issue-to-delivery` and `pr-convergence-fix`.
- **Node `access` Guardrails, Parallel Write Coordination & Cross-Vendor Providers**:
  - Orchestrable node `access=none|readonly|write` with CLI/sandbox enforcement for `claude` and `codex` (explicitly surfacing `.git` read-only in Codex X-ray), best-effort `readonly` (fail-closed `none`) for `pi`, deterministic `mock` driver, plus Tier 2 decision APIs (`anthropic`, `openai`, `gemini`, `deepseek`).
  - Liveness-first CLI timeout defaults (`timeoutMs=0`, `idleTimeoutMs=1800000`) with `simpleflow retry --timeout / --idle-timeout` overrides, automatic parallel-write coordinator/sibling prompt awareness, and PID-checked run-level workspace active-write lock.
- **Runtime Observability & Agent Visibility**:
  - Browser-safe normalized stream events (`[Tool]`, `[Cmd]`, `[Thinking]`), single-cursor `events.jsonl` SSE tail, live CLI `stderr` progress (`--progress text|jsonl|quiet`), `simpleflow status` and `simpleflow inspect --summary` with latest synthesis verdict/counts, plus `simpleflow export --flow/--lens`.
  - Partial failure recovery via `simpleflow retry` (`mode=resume|fresh`) and multi-round `gateHistory` deduplication.
- **Multi-Project Control Plane & Visual Studio**:
  - User-level `SIMPLEFLOW_HOME` (`~/.simpleflow`) workspace registry, cross-repo run index, and 3-tier asset resolution (`presets < global < project`).
  - React Flow Studio Canvas with live Edit↔Run sync, EN/ZH i18n across all 5 presets and 10 Lenses, light/dark themes, workspace switcher, runs drawer, and interactive Human Gate triage.
  - Loopback-only server binding by default (`--allow-non-loopback` explicit opt-in with loud security warning).
- **External User Onboarding, Relocatable Release Bundle & Orchestrator Skill**:
  - Relocatable zero-build release archive (`scripts/pack-release.sh` -> `simpleflow-v0.1.0.tar.gz` + `SHA256SUMS.txt`) and source installer (`scripts/install.sh`), plus `simpleflow doctor`, `simpleflow init`, `simpleflow ui`, and `simpleflow skill install`.
  - Principle-distilled orchestrator skill (`skills/simpleflow-orchestrator/SKILL.md` + `references/workflow-design.md` + install-time `examples/*.sf`) with dual install modes (`--mode on-demand` non-intrusive default vs `--mode proactive`).
