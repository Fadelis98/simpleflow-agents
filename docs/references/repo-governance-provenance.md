# AI-Native Repo Governance Provenance & Boundaries

> **Document class**: Fact (reference provenance and adoption boundary record).

This document records the methodology sources adapted for `SimpleFlow` and draws explicit boundaries between adopted practices and deliberately deferred complexity.

## References

- Harness Engineering & Inverted Pyramid (`@poteto` / `@wquguru`):
  - https://x.com/wquguru/status/2123269893588152709
  - https://github.com/cursor/plugins/tree/main/pstack
  - https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md
  - https://github.com/poteto/verification-skill-example
- Plugin Isolation & Event-Sourced Time (`deepseek-ai/deepseek-harness`):
  - https://github.com/deepseek-ai/deepseek-harness
- Durable Control Plane (`loopx-project/loopx`):
  - https://github.com/loopx-project/loopx

## Adopted on Day 0

- **Inverted Pyramid**: Strict `AGENTS.md` line cap (`DOC001`), zero crutch comments (`CMT001`), structured expiring exceptions (`DOC002`).
- **Self-Tested Architecture Linter**: `scripts/lint_arch.py` with 4-line actionable diagnostics, `--json`, and `--self-test` proving every rule fires.
- **Plugin Isolation (`DEP001`, `DEP002`)**: Workspace packages strictly layered; provider drivers (`claude`, `codex`, `pi`, `mock`, `openai`, `anthropic`, `gemini`) never import sibling internals.
- **Domain Guardrails (`SEC001`, `GIT001`)**: No `eval`/`new Function` in core expression evaluation; zero GitHub coupling in `packages/core`.
- **Event-Sourced Run State**: Append-only run logs + step snapshots under `.simpleflow/runs/` for crash resume, `gate` pause/resume, and step diff inspection.
- **Native-Git Durable Control Plane**: `docs/CONTROL.md` with typed `HUMAN_GATE` vs `AUTO_GATE` and Evidence Log.
- **Headless Verification Lever**: `simpleflow` CLI supports `--json`, `--dry-run`, `--help`, and Mock-driver golden scenarios wired directly into `scripts/verify.sh`.

## Deliberately Not Adopted (for v1)

- **Micro-managing coding agent internal loops**: `SimpleFlow` does not micromanage internal unit-test retries or sub-agent file searches inside a single coding agent session.
- **Free-form drag-and-drop DAG canvas (e.g., ReactFlow)**: v1 uses a structured pipeline + Lens slot UI backed by readable YAML templates; revisit only if real workflows outgrow structured control flow.
- **External orchestration database / queue (Postgres / Redis / Temporal)**: Native filesystem JSONL run logs + `docs/CONTROL.md` keep local execution zero-dependency.
- **Antigravity / Gemini CLI driver**: Deferred until its CLI flags stabilize (Gemini REST API is supported as a lightweight Decision API driver).
