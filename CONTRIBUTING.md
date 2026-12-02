# Contributing to SimpleFlow

Thank you for your interest in contributing to **SimpleFlow**!

## Development Toolchain

SimpleFlow uses a shared pnpm TypeScript workspace. While end-user runtime supports **Node.js 22+ (`>= 22.14.0`)**, the contributor verification gate (`./scripts/verify.sh`) enforces exact pinned toolchain parity:

- **Node.js**: `22.14.0` (pinned in `.nvmrc` / `.node-version`)
- **Package manager**: Corepack `pnpm@10.6.5` (pinned in `package.json`)

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run test
```

For local Web Studio development with hot reload:

```bash
pnpm run serve      # HTTP + SSE API on http://127.0.0.1:4310
pnpm run dev:web    # Vite dev server with proxy
```

## Verification Gate & Architecture Linter

Before opening a pull request or committing changes, install the local pre-commit hook and run the unified verification gate:

```bash
./scripts/install-hooks.sh
./scripts/lint-arch.sh --self-test
./scripts/verify.sh --require-clean --json
```

`./scripts/verify.sh` verifies:
1. Toolchain parity (`.nvmrc` & `packageManager`)
2. Architecture linter self-test & repo rules (`DOC001`, `DOC002`, `CMT001`, `FILE001`, `DEP001`, `DEP002`, `SEC001`, `GIT001`)
3. Documentation governance and relative link integrity
4. Full TypeScript workspace build, strict typecheck, and unit tests
5. Deterministic Mock-driver CLI validation and golden regression scenarios
6. Git working-tree hygiene

## Engineering & Governance Contracts

- [AGENTS.md](AGENTS.md) — Operational contract and Rule-to-Enforcement Map (for both humans and coding agents)
- [docs/PRINCIPLES.md](docs/PRINCIPLES.md) — Engineering philosophy and decision heuristics
- [docs/DESIGN.md](docs/DESIGN.md) — Architecture and data contracts
- [docs/adr/README.md](docs/adr/README.md) — Architecture Decision Records (`0001`–`0006`)
- [docs/CONTROL.md](docs/CONTROL.md) — Active slice tracking and gate status
- [docs/feature-map/README.md](docs/feature-map/README.md) — Subsystem inventory (update when adding commands, endpoints, or packages)

## Submitting Changes

1. Keep pull requests focused on a single atomic change.
2. Add or update unit tests (especially for new CLI commands, DSL rules, or driver invariants).
3. Ensure `./scripts/verify.sh --require-clean --json` passes with zero errors.
4. Keep `packages/core` free of GitHub API / `gh` CLI coupling (`GIT001`) and free of `eval` / `new Function` (`SEC001`).
