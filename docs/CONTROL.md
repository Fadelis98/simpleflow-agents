# SimpleFlow Control Plane (`CONTROL.md`)

> **Document class**: State (overwrite as active milestones or gate status change).
> **Responsibility**: Track active release scope, `Owned Paths`, and typed gates; verification records live in [EVIDENCE_LOG.md](EVIDENCE_LOG.md) and stable contracts in [AGENTS.md](../AGENTS.md).

## Active Objective

Public baseline **v0.3.0**: 4 orthogonal node kinds (`agent`, `synthesize`, `check`, `gate`), 6 verified pure-CLI coding agent drivers (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`), 3-Tier 10 curated preset flows & 4-Group 19 built-in engineering Lenses, Directory Packs & official example pack (`examples/packs/release-readiness-audit/`) with static linting (`simpleflow lint`), explicit context edges (`~>`), multi-project local control plane & React Flow Studio, onboarding CLI (`doctor`/`init`/`ui`/`skill`), and relocatable release packaging.

## Release Milestones

| Milestone | Scope | Owned Paths | Gate | Status |
| :--- | :--- | :--- | :--- | :--- |
| **v0.3.0** | Public release of SimpleFlow (`core`, `cli`, `server`, `web`, `presets`, `examples`, `skills`, onboarding & release bundler) | `packages/**`, `presets/**`, `examples/**`, `skills/**`, `scripts/**`, `docs/**`, `README.md`, `README.zh-CN.md` | `HUMAN_GATE: G-RELEASE` | `DONE` |

## Gate Definitions

- **`HUMAN_GATE: G-RELEASE`** — Maintainer sign-off required before tagging a public release, backed by `./scripts/verify.sh --require-clean --json`. *(Agents may NEVER self-approve.)*

## Evidence Log

Full chronological verification history lives in [docs/EVIDENCE_LOG.md](EVIDENCE_LOG.md).
