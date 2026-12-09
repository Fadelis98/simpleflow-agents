# ADR 0005: Orchestrable Node Access Enforcement and Explicit Context Edges

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-12-01
- **Status**: Accepted (Amended by [ADR 0009](0009-remove-probe-node-and-converge-to-four-node-kinds.md))

## Context

Real-world cross-vendor dogfooding (`Claude Code CLI` + parallel read-only `Codex CLI` + `Claude` synthesis) exposed two structural gaps in the S3 Graph IR:

1. **Tool/Sandbox Access**: CLI drivers ignored node `readonly` flags, forcing manual provider aliases (`claude`, `claude-synth`, `codex-ro`) in `.simpleflow/config.yaml` and preventing flows from toggling pure-text vs read-only source-inspecting `synthesize` nodes.
2. **Explicit Data Handoff**: `->` edges pass control flow only. Multi-round `gate -> revise -> re_review -> synth` loops suffered from Review Creep because later reviewers could not see prior human tradeoff decisions, and `readonly` plan nodes followed by `mode=fresh` builders silently dropped context unless manually interpolated.

## Decision

1. **Unified Node `access=none | readonly | write` (`S4-2`)**:
   - Defaults by kind: `synthesize` -> `"none"` (intentional change from legacy hard-coded `readonly: true` to enable fast zero-tool synthesis; overridable via `access=readonly`), `probe` -> `"readonly"`, `agent` -> `"write"`.
   - Backward compatibility: legacy `readonly` / `readonly=false` remain accepted and preserved by the formatter when equivalent; explicit conflicting `(access, readonly)` combinations fail validation deterministically.
   - Fail-closed CLI driver enforcement: `ClaudeCliDriver` maps `none` to `--tools "" --strict-mcp-config` and `readonly` to `--tools Read,Glob,Grep --strict-mcp-config`; `CodexCliDriver` places `-s read-only` / `-s workspace-write` before `resume` and rejects `access="none"` until a zero-tool mode exists. Conflicting `extraArgs` (e.g. `--permission-mode bypassPermissions` under `readonly`) fail preflight before spawning; write-only permission flags belong in typed `writeArgs`.
   - Parallel scheduler separates `write` and non-`write` nodes into distinct batches so post-hoc git dirty-tree diagnostics remain attributable per node.
2. **Explicit Context Edges `~>` & Multi-Round Gate History (`S4-1`)**:
   - Extend `FlowEdge` with `kind: "control" | "context"` (`~>` in `.sf`, dashed edges on Canvas). Context edges never enter scheduling (`isControlEdge()` guards entry nodes, reachability, `evaluateOutgoingEdges`, `max_steps`, and layout ranks), disallow `when`/`max` and `node ~> gate`.
   - Multi-round gate decisions persist per `(gateId, iteration)` in append-only events (`gate.waiting` / `gate.resolved`) with a derived `gateHistory` view truncated cleanly on `fork`, and deduplicated `(gateId, iteration, targetId)` delivery.

## Alternatives Considered & Rejected

- **Implicit global broadcast of prior outputs / gate decisions**: Rejected because it violates explicit graph composability and bloats prompts of unrelated clean-room nodes.
- **Relying solely on soft prompt text + post-hoc git diff for readonly**: Rejected because mechanism beats prompt (`mechanism-over-prompt`) and shared-workspace git diffs cannot catch non-git mutations or parallel writes.

## Revisit Conditions

- Revisit `node ~> gate` prohibition if human triage panels need explicit non-scheduling upstream attachments beyond `review_from`.
- Revisit Codex `access="none"` rejection if upstream Codex CLI adds a native zero-tool flag.
