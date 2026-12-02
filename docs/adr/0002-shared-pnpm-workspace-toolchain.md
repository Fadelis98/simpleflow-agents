# ADR 0002: System-Shared Node.js and Corepack pnpm Workspace Toolchain

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-11-28
- **Status**: Accepted

## Context

During `S1-CORE`, a per-repo `.venv/` directory was introduced that installed an isolated copy of `pnpm` inside `.venv/tools` and symlinked Node binaries per repository. Maintaining a local `.venv/` toolchain inside each Node/TypeScript repository duplicates package manager binaries and store caches unnecessarily when multiple sibling monorepos share the same host Node LTS version.

## Decision

1. **System-Shared Node + Corepack `pnpm`**: Pin Node.js `22.14.0` (`.nvmrc`, `.node-version`) and `packageManager: "pnpm@10.6.5"` (`package.json`), managed via host Corepack (`~/.local/bin/node`, `~/.local/bin/pnpm`) with shared user-level pnpm store/cache directories.
2. **No Per-Repo `.venv/` Wrapper**: Remove `.venv/` and `scripts/setup-env.sh`; standard setup is `pnpm install` (or `pnpm install --frozen-lockfile` in CI).
3. **Mechanical Verification**: `scripts/verify.sh` checks both `node -v` (against `.nvmrc`) and `pnpm -v` (against `package.json`'s `packageManager`).

## Alternatives Considered & Rejected

- **Per-repo `.venv/` installing `pnpm` locally**: Rejected due to redundant disk/setup overhead across sibling repositories and unnecessary custom bootstrap scripts.
- **`npm` workspaces**: Rejected because `SimpleFlow` already relies on `pnpm-workspace.yaml` (`workspace:*` protocol) and strict dependency isolation.

## Revisit Conditions

- If multiple repositories on the same host require conflicting Node major versions without `nvm`/`fnm`/`mise`, revisit per-repo PATH shims or `mise.toml`.
