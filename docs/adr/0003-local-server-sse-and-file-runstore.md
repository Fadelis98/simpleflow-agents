# ADR 0003: Local Control Server via Node HTTP + SSE and File-Backed RunStore

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-11-28
- **Status**: Accepted

## Context

`S2-WEB` requires a local browser console (`packages/web`) to launch flows, stream live step events, approve/revise human `gate` checkpoints, and fork past runs without requiring an external database or Redis broker.

## Decision

1. **Node Built-in HTTP + Server-Sent Events (`packages/server/src/app.ts`, `event-bus.ts`)**: Serve REST endpoints (`/api/runs`, `/gate`, `/fork`, `/lenses`, `/config`) and unidirectional live run streaming (`/stream`) over standard HTTP + SSE instead of WebSockets.
2. **Append-Only Filesystem RunStore (`.simpleflow/runs/`)**: Persist run metadata, step snapshots, and event logs directly as files under `<cwd>/.simpleflow/runs/` (ignored in `.gitignore`), shared cleanly between `packages/cli` and `packages/server`.

## Alternatives Considered & Rejected

- **WebSockets + custom reconnection framing**: Rejected because control actions are discrete HTTP POSTs and live log streaming is unidirectional, where native `EventSource` (SSE) is simpler and auto-reconnects.
- **Embedded SQLite / Postgres server**: Rejected to keep local execution zero-native-dependency and keep run trajectories directly inspectable as plain files.

## Revisit Conditions

- If bidirectional real-time terminal PTY attachment or multi-user concurrent remote hosting is introduced, evaluate WebSockets and a transactional state store.
