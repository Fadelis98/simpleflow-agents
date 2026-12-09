# Architecture Decision Records (ADRs)

> **Document class**: Fact (immutable decision log index).
> **Responsibility**: Index hard-to-reverse architectural decisions, rejected alternatives, and revisit triggers; active slice state lives in [CONTROL.md](../CONTROL.md).
> **Maintenance**: Append new 20–40 line ADRs using [0000-template.md](0000-template.md) and mark superseded entries rather than deleting them.

| ADR | Title | Status | Date |
| :--- | :--- | :--- | :--- |
| [0001](0001-core-architecture.md) | Macro Session Orchestration, Dual-Core Flow+Lens, and Two-Tier Providers | Accepted | 2026-11-28 |
| [0002](0002-shared-pnpm-workspace-toolchain.md) | System-Shared Node.js and Corepack pnpm Workspace Toolchain | Accepted | 2026-11-28 |
| [0003](0003-local-server-sse-and-file-runstore.md) | Local Control Server via Node HTTP + SSE and File-Backed RunStore | Accepted | 2026-11-28 |
| [0004](0004-graph-script-dsl-sdk-and-visual-canvas.md) | Flat Graph Script DSL, Dual-Layer SDK/CLI, and Interactive Visual Canvas | Accepted | 2026-12-01 |
| [0005](0005-node-access-and-context-edges.md) | Orchestrable Node Access Enforcement and Explicit Context Edges | Accepted | 2026-12-01 |
| [0006](0006-multi-project-control-plane-and-three-tier-assets.md) | User-Level Multi-Project Control Plane and Three-Tier Asset Scopes | Accepted | 2026-12-01 |
| [0007](0007-pure-cli-drivers-best-effort-readonly-and-packs.md) | Pure-CLI Provider Architecture, Best-Effort `readonly`, and Directory Packs | Accepted | 2026-12-07 |
| [0008](0008-deterministic-check-node-and-pack-resources.md) | Deterministic `check` Node and Optional `packs/<name>/resources/` | Accepted | 2026-12-07 |
| [0009](0009-remove-probe-node-and-converge-to-four-node-kinds.md) | Remove `probe` Node Kind and Converge to 4 Orthogonal Node Kinds | Accepted | 2026-12-08 |
