# AGENTS.md — SimpleFlow Operational Contract

> **Document class**: Fact. Update only when repo-wide operational contracts, workspace invariants, or enforcement mappings change; route active slice state to [docs/CONTROL.md](docs/CONTROL.md) and verification history to [docs/EVIDENCE_LOG.md](docs/EVIDENCE_LOG.md).

Always-loaded execution contract for coding agents working in `SimpleFlow`.
Philosophy and decision heuristics live in [docs/PRINCIPLES.md](docs/PRINCIPLES.md); active plan and gates live in [docs/CONTROL.md](docs/CONTROL.md).

## 1. Before Editing

1. Read [docs/CONTROL.md](docs/CONTROL.md) for active slice, `Owned Paths`, and gate status.
2. Restate the slice goal, boundaries, and key tradeoffs before making large edits.
3. Stay strictly inside the active slice's `Owned Paths`.

## 2. Verification & Toolchain

- **Pinned Runtime**: System-shared Node.js `22.14.0` (`.nvmrc`, `.node-version`) + Corepack `pnpm@10.6.5` (`package.json`), TypeScript strict mode (`tsconfig.base.json`).
- **Unified Gate**: `./scripts/verify.sh --json` (must pass before any commit); `./scripts/verify.sh --require-clean --json` (must pass before crossing any Gate or starting a new Phase).
- **Linter Self-Test**: `./scripts/lint-arch.sh --self-test` (must pass whenever `scripts/lint_arch.py` changes).
- **Git Hooks**: `./scripts/install-hooks.sh` wires `.githooks/pre-commit` to `./scripts/verify.sh`.

## 3. Hard Gate Policy

- Every gate in [docs/CONTROL.md](docs/CONTROL.md) is typed as `HUMAN_GATE` or `AUTO_GATE`.
- **Agents may NEVER downgrade, bypass, or self-approve a `HUMAN_GATE`.** Stop and hand off with Evidence Log proof.
- Only `AUTO_GATE` may be cleared via `./scripts/verify.sh --json` plus independent verification.

## 4. Rule-to-Enforcement Map

| Rule ID | Invariant | Automated Enforcement | Reference |
| :--- | :--- | :--- | :--- |
| `DOC001` | Keep `AGENTS.md` <= 120 lines (error > 160) | `scripts/lint_arch.py` | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) |
| `DOC002` | `lint-allow:` requires `reason`, `expires`, `approved-by` and must not be expired | `scripts/lint_arch.py` | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) |
| `CMT001` | No crutch comments (`hack`, `do not remove`) or unapproved lint suppressions | `scripts/lint_arch.py` | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) |
| `FILE001` | Keep source modules <= 500 lines (error > 800) | `scripts/lint_arch.py` | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) |
| `DEP001` | Strict workspace layering (`core` -> none; `cli`/`server` -> `core`; `web` -> `core` contracts) | `scripts/lint_arch.py` | [docs/adr/0001-core-architecture.md](docs/adr/0001-core-architecture.md) |
| `DEP002` | Provider drivers under `packages/core/src/providers/*` never import sibling drivers | `scripts/lint_arch.py` | [docs/adr/0001-core-architecture.md](docs/adr/0001-core-architecture.md) |
| `SEC001` | No `eval()` or `new Function()` in `packages/core` (safe expression evaluator only) | `scripts/lint_arch.py` | [docs/adr/0001-core-architecture.md](docs/adr/0001-core-architecture.md) |
| `GIT001` | `packages/core` stays GitHub-free (no `gh` CLI or GitHub API coupling) | `scripts/lint_arch.py` | [docs/adr/0001-core-architecture.md](docs/adr/0001-core-architecture.md) |
| `GIT_CLEAN` | Clean tree before Gates/Phases & `docs/EVIDENCE_LOG.md` parity | `scripts/verify.sh --require-clean` | [docs/CONTROL.md](docs/CONTROL.md) |

## 5. Escalation & Change Discipline

- **Atomic Commit Cadence**: Create one verified local commit per completed atomic slice (`./scripts/verify.sh` pass, referencing the slice ID); verify `./scripts/verify.sh --require-clean` before crossing any Gate or Phase. Never `git push` unless explicitly requested.
- **3-Strike Stop-Loss**: After 3 failed attempts on the same blocker, stop editing, log evidence in [docs/EVIDENCE_LOG.md](docs/EVIDENCE_LOG.md), and escalate to the user.
- **Scrap Signals & Epistemic Discipline**: If workarounds repeat or require `any`/`@ts-ignore`, stop patching and redesign via an ADR. Distinguish `[Fact]`/`[Analysis]`/`[Proposal]`/`[Open]`/`[Confirmed]` in design docs and reviews; never treat proposals as accepted decisions.
- **Metadata & ADR Sync**: When adding a package/driver/CLI command or closing a milestone, update `DEP001`/`DEP002`, [docs/feature-map/README.md](docs/feature-map/README.md), and check `docs/adr/` for unrecorded toolchain/packaging/architecture decisions.
