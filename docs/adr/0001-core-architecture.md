# ADR 0001: Macro Session Orchestration, Dual-Core Flow+Lens, and Two-Tier Providers

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-11-28
- **Status**: Accepted

## Context

Modern coding agents (`claude`, `codex`, `pi`) already execute strong internal autonomy loops, yet single-session work suffers from same-vendor blind spots, tunnel vision, and lack of durable human heuristic injection across stages. Meanwhile, GitHub PR batch management belongs in a separate external PR workbench and must not pollute the core flow engine.

## Decision

1. **Macro Session-Level Wrapper + Dual-Core Model**: `SimpleFlow` orchestrates whole agent sessions (`fresh | resume | fork`) via structured control flow (`agent`, `probe`, `fanout`, `synthesize`, `loop`, `when`, `gate`) paired with a first-class reusable `Lens` library for handoff heuristic injection.
2. **TypeScript Full-Stack Monorepo (`DEP001`)**: Four strictly layered workspaces:
   - `packages/core`: pure engine, schemas, safe expression evaluator (`SEC001`), isolated provider plugins (`DEP002`), and append-only run store (zero GitHub coupling, `GIT001`).
   - `packages/cli`: headless runner and verification lever (`--json`, `--dry-run`, `--help`).
   - `packages/server`: local HTTP + SSE control server wrapping `core`.
   - `packages/web`: React + Vite pipeline UI and `gate` triage console consuming `core` contracts and `server` HTTP/SSE APIs.
3. **Two-Tier Provider Boundary**:
   - **Tier 1 (Long-Horizon Coding CLIs)**: `claude`, `codex`, `pi`, plus deterministic `mock` for offline verification.
   - **Tier 2 (Lightweight Decision APIs)**: pure `fetch` drivers for `openai`-compatible (DeepSeek/OpenAI/local), `anthropic`, and `gemini` REST APIs used for `synthesize`, `output_schema` extraction, and routing decisions.

## Alternatives Considered & Rejected

- **Merge GitHub PR workbench into SimpleFlow**: Rejected because GitHub Issue/PR/worktree lifecycles pollute the general-purpose Flow+Lens domain model; external PR workbenches invoke `simpleflow` headlessly via CLI instead.
- **Python backend + TS frontend**: Rejected to keep shared Zod/TS contracts across `core`, `cli`, `server`, and `web` in a single language.
- **Integrate Antigravity/Gemini CLI in v1**: Rejected because its CLI interface is rapidly iterating; Gemini REST API is supported at Tier 2.

## Revisit Conditions

- Revisit provider isolation or expression syntax if real flows require arbitrary subflow recursion or cross-provider sandbox merging (`isolate_workspace`).
- Revisit Antigravity/Gemini CLI support once its headless JSON stream and session flags stabilize.
