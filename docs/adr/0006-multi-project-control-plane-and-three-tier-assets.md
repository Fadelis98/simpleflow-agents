# ADR 0006: User-Level Multi-Project Control Plane and Three-Tier Asset Scopes

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-12-01
- **Status**: Accepted

## Context

`ADR 0003` bound the local HTTP/SSE control server to a single `cwd`. During parallel development across multiple sibling repositories, this caused stale multi-port servers, invisible CLI-launched runs across repositories, repeated provider/Lens duplication per repo, and false-positive target-repo linter warnings when `.simpleflow/` was not excluded.

## Decision

1. **Project-Local Runs by Default + Partitioned `SIMPLEFLOW_RUNS_DIR` Override**:
   - Runs remain stored in `<repo>/.simpleflow/runs/<runId>/` by default.
   - Setting `SIMPLEFLOW_RUNS_DIR` redirects runs to `<SIMPLEFLOW_RUNS_DIR>/<repo-slug>-<path-hash>/<runId>/` (avoiding flat-directory ID collisions while keeping directories human-identifiable). Explicit SDK `runsDir` remains an exact directory override.
2. **User-Level Lightweight Discovery Index (`SIMPLEFLOW_HOME`, default `~/.simpleflow/`)**:
   - Resolved dynamically per operation (never module-cached) so automated tests isolate completely via `SIMPLEFLOW_HOME`.
   - `workspaces.json`: registered local repository paths with canonical symlink resolution and lock-guarded merge-on-write.
   - `runs-index.jsonl`: append-only discovery index (`runId`, `workspaceId`, `cwd`, `runsDir`, `flowId`, `status`, timestamps) reconstructible from `state.json`; missing directories surface as `stale: true`.
   - `RunLocator` resolves any `runId` across active workspace, `runs-index.jsonl`, and registered workspaces, fixing server `body.cwd` storage ownership so runs always persist in their target project's store.
3. **Three-Tier Asset & Raw Config Precedence (`presets` < `~/.simpleflow/` (`global`) < `<repo>/.simpleflow/` (`project`))**:
   - `loadLenses` and `loadFlows` layer `preset` -> `global` -> `project` (reading legacy `"user"` as project-scoped for backward compatibility).
   - `loadConfig` merges raw global and project YAML before Zod defaulting (field-level merge per provider ID, replacing arrays and full-replacing on `tier`/`kind` change) so saving project config never materializes inherited globals.
4. **HTTP Workspace Isolation**:
   - Server endpoints scope requests via registered `workspaceId` (validating directory existence and canonical paths) rather than arbitrary `?cwd=` traversal.

## Alternatives Considered & Rejected

- **Centralizing all run files into `~/.simpleflow/runs/` by default**: Rejected because project-local `.simpleflow/runs/` keeps git-ignored artifacts inspectable next to each repository and preserves offline portability.
- **Embedded SQLite for cross-project indexing**: Rejected to preserve zero-native-dependency simplicity and plain-file inspectability (`ADR 0003`).

## Revisit Conditions

- Revisit JSONL index compaction if a single user accumulates >10,000 historical runs across workspaces.
