# ADR 0004: Flat Graph Script DSL, Dual-Layer SDK/CLI, and Interactive Visual Canvas

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-12-01
- **Status**: Accepted (Amended by [ADR 0008](0008-deterministic-check-node-and-pack-resources.md) and [ADR 0009](0009-remove-probe-node-and-converge-to-four-node-kinds.md))

## Context

The v1 nested-tree YAML flow schema (`loop.steps`, `fanout.branches`, and conditional `when` branches) complicated both authoring and visualization: expressing simple cyclic review flows required 90+ lines of nested YAML, while the frontend relied on heuristic grouping to render read-only DOM boxes without script transparency or direct graph editing.

## Decision

1. **Flat Graph IR + `.sf` Script DSL as Single Source of Truth**: Replace nested control-flow trees with an explicit flat directed graph (`nodes[]` of `agent | probe | synthesize | gate` + `edges[]` with `when`, `max`, `label`) backed by a compact browser-safe `.sf` text DSL (`parseFlowScript` / `formatFlowScript` / `validateFlowGraph`) supporting lossless round-trip and portable inline `lens` bundling.
2. **Dual-Layer Programmable Surface**: Expose both a fluent graph builder (`flow(...)`) and an imperative primitive client (`createSimpleFlow(...)`) in `@simpleflow/core/sdk`, alongside atomic CLI primitives (`simpleflow call`, `run --script-stdin`, `export --bundle-lenses`, `format`).
3. **Interactive Visual Canvas (`@xyflow/react` + `@dagrejs/dagre`)**: Render `.sf` nodes and arrows directly in `packages/web` with Canvas, Split, and Script modes, bidirectional Canvas <-> Script sync, drag-and-drop Lens attachment, and live run highlighting.

## Alternatives Considered & Rejected

- **Pure imperative TS workflows (`.flow.ts`)**: Rejected because arbitrary JS/TS control flow prevents lossless reverse synchronization from visual canvas edits back to source scripts.
- **Flat Graph YAML only (`.sf.yaml`)**: Rejected in favor of `.sf` text DSL because `node` + `A -> [B, C]` arrow syntax is far more concise for both humans and LLMs to read, author, and share.

## Revisit Conditions

- Revisit graph scheduling if workflows require dynamic sub-graph instantiation beyond static node/edge definitions and `max` edge caps.
