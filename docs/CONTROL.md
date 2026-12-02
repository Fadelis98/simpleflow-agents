# SimpleFlow Control Plane (`CONTROL.md`)

> **Document class**: State (overwrite as active milestones or gate status change).
> **Responsibility**: Track active release scope, `Owned Paths`, and typed gates; verification records live in [EVIDENCE_LOG.md](EVIDENCE_LOG.md) and stable contracts in [AGENTS.md](../AGENTS.md).

## Active Objective

Public baseline **v0.1.0**: macro session-level `.sf` workflow engine, reusable engineering Lens injection, fail-closed node `access`, explicit context edges (`~>`), multi-project local control plane & React Flow Studio, onboarding CLI (`doctor`/`init`/`ui`/`skill`), and relocatable release packaging.

## Release Milestones

| Milestone | Scope | Owned Paths | Gate | Status |
| :--- | :--- | :--- | :--- | :--- |
| **v0.1.0** | Initial public release of SimpleFlow (`core`, `cli`, `server`, `web`, `presets`, `skills`, onboarding & release bundler) | `packages/**`, `presets/**`, `skills/**`, `scripts/**`, `docs/**`, `README.md`, `README.zh-CN.md` | `HUMAN_GATE: G-RELEASE` | `DONE` |

## Gate Definitions

- **`HUMAN_GATE: G-RELEASE`** — Maintainer sign-off required before tagging a public release, backed by `./scripts/verify.sh --require-clean --json`. *(Agents may NEVER self-approve.)*

## Evidence Log

Full chronological verification history lives in [docs/EVIDENCE_LOG.md](EVIDENCE_LOG.md).
