# Changelog

All notable changes to SimpleFlow are documented in this file.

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
