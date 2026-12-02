# SimpleFlow Engineering Principles

> **Document class**: Fact (stable engineering philosophy; edit only when core principles or decision heuristics change).
> **Responsibility**: Provide the product/engineering North Star and 6-step decision heuristic for uncovered gaps; operational rules live in [AGENTS.md](../AGENTS.md) and active slice state in [CONTROL.md](CONTROL.md).
> **Maintenance**: Update only on deliberate governance or architectural shifts; keep transient task state and logs out of this file.

## North Star

`SimpleFlow` wraps **outside** long-running coding agent sessions. It solves what a single agent loop structurally cannot solve alone:

1. **Cross-vendor & clean-room independence** across `claude`, `codex`, `pi`, and lightweight decision APIs (`openai`-compatible, `anthropic`, `gemini`).
2. **First-class Lens injection**: encoding durable human engineering heuristics and meta-corrections (e.g., abstraction-level checks, tradeoff-over-patching, test curation) at stage handoffs.
3. **Macro structured control flow**: bounded loops, safe deterministic conditions, human `gate` triage checkpoints, and append-only replayable run logs.

## Inverted Pyramid of Enforcement

Encode invariants in strict descending priority:

1. **Architecture & Types**: Make invalid states unrepresentable via strict TypeScript types, Zod schemas, and isolated package/plugin boundaries (`DEP001`, `DEP002`).
2. **Custom Lints & Behavioral Tests**: Automate structural and domain invariants in self-tested `scripts/lint_arch.py`, unit tests per provider/engine module, and headless CLI golden scenarios.
3. **Minimal Prose**: Keep `AGENTS.md` concise (`DOC001`). Delete prose rules once types or lints enforce them.
4. **Human Review**: Reserve human attention for irreversible architecture boundaries and `HUMAN_GATE` checkpoints.

## 6-Step Decision Heuristic (For Uncovered Gaps)

When encountering a design question not yet covered by an ADR or lint rule:

1. **Check the abstraction layer**: Does this belong *outside* a long-running coding agent session, or should the coding agent handle it internally?
2. **Check the Dual-Core fit**: Can it be expressed as a reusable `Lens` or a runtime binding on existing primitives rather than adding a new node type?
3. **Preserve plugin isolation**: Keep provider drivers decoupled behind the minimal driver contract (`DEP002`).
4. **Preserve `SimpleFlow` vs external PR workbench separation**: Never leak GitHub PR/Issue concepts into `packages/core` (`GIT001`).
5. **Prefer event-sourced durability**: Persist state transitions to append-only run logs so runs remain resumable, inspectable, and forkable.
6. **Verify headlessly**: Every new runtime capability must have a deterministic Mock-driver test runnable via `./scripts/verify.sh --json`.

## Provenance

See [docs/references/repo-governance-provenance.md](references/repo-governance-provenance.md) for source links and explicit Adopted vs. Deliberately Not Adopted boundaries.
