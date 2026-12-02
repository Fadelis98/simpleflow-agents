# SimpleFlow Workflow Design Guide

A compact mental model for authoring custom `.sf` workflows. Mechanics already enforced by `simpleflow validate` / `--dry-run` (dangling `from=`, context races, missing gate loops, unused inputs, driver access effects, workspace write locks) are verified automatically at dry-run time.

## 1. When to Split Nodes (4 Valid Boundaries)

Keep cohesive work inside a single Macro Agent (e.g., reading an issue + inspecting code + drafting a brief; or implementing + writing focused tests). Split into separate nodes **only** when crossing:

1. **Clean-Room Isolation (`mode=fresh`)**: An independent session audits work it did not author.
2. **Provider Diversity (`claude` vs `codex`)**: Distinct model families catch different blind spots.
3. **Permission Boundary (`none` / `readonly` / `write`)**: Separate read-only framing/review from code mutation or zero-tool synthesis.
4. **Human Gate (`gate`)**: Pause for owner decisions, tradeoffs, or scope sign-off.

## 2. Three Orthogonal Primitives (+ Composition)

Pick the smallest primitive matching your starting state:

- **Primitive A (`diff-review-gate`)**: Target artifact already exists -> parallel read-only Lenses -> `synthesize` -> `gate`.
- **Primitive B (`investigate-decide-gate`)**: Problem is open/unknown -> neutral `frame` (no judgment lenses) -> paired `->` / `~>` parallel cross-vendor Lenses -> `synthesize` -> `decision_gate`.
- **Primitive C (`implement-review-gate`)**: Spec is known -> `implement` -> parallel Lenses -> `synthesize` -> bounded incremental convergence loop (`mode=resume`) + `probe` -> `human_gate`.

For uncertain multi-stage projects, prefer running Primitive B first and Primitive C second as separate runs. Only stitch them into a composite graph (`issue-to-delivery`, `pr-convergence-fix`) when you want continuous end-to-end replay.

## 3. Resilient Convergence & Timeouts

- **Do not guess tight wall-clock `timeout=` per node**: Agents systematically misestimate task duration. SimpleFlow defaults CLI coding agents to **liveness-first idle timeouts** (no arbitrary wall-clock kill; only stalled silent processes time out).
- **Assume incremental progress on large tasks**: Use generous convergence caps (`max=5..8`) so independent review/verification acts as an objective checkpoint feeding the next `mode=resume` continuation round—not a brittle 1-shot bet.
- **Prevent premature stopping at the lightest layer**: Prefer the underlying coding agent's own persistence/goal settings first; if needed, add a cheap `access=none` Tier-2 API `probe` check to verify completion before entering expensive multi-lens review.

## 4. Context Flow, `SynthesizeResult`, and Lenses

- **`~>` clips each upstream section at 8,000 characters**: Ask `frame` / planning / delivery nodes for concise final summaries (`< 6,000` chars) so key details are never truncated.
- **Keep `synthesize` pure (`access=none`) and schema-aligned**: Every `synthesize` node enforces `SynthesizeResult` (`verdict`: `PASS | MINOR_FIX | NEEDS_HUMAN_TRADEOFF | MAJOR_REWORK`, `summary`, `actionable[]`, `tradeoffs[]` with `conflictSummary`, `scopeRisks[]`, `noopNotes[]`). Align your prompt to those four buckets (and omit `NEEDS_HUMAN_TRADEOFF` only in intentionally autonomous flows without a gate).
- **Compose Lenses**: Pair domain-specific inline `lens` cards with built-in generic Lenses (`simpleflow list lenses`), especially `signal-and-impact-calibration` and `tradeoff-over-patching` on `synthesize`. Keep neutral framing nodes free of judgment lenses to avoid anchoring reviewers.

## 5. Provider × Access Reality & Parallel Execution

Check `--dry-run` X-ray (`accessEffect`) to verify what each provider actually allows:
- `claude` `readonly` = `Read,Glob,Grep` only (no Bash/MCP); `none` = zero tools; `write` = full tools + `writeArgs`.
- `codex` `readonly` = OS sandbox `-s read-only` (read-only local commands allowed); `write` = `-s workspace-write` (**`.git` is read-only**, so do not require `git commit` inside Codex sandboxed nodes); `none` = unsupported.
- Tier-2 APIs (`anthropic`, `openai`, `gemini`, `deepseek`) = stateless `access=none` (fast/cheap for `synthesize` and lightweight probes).

**Parallelism**:
- **Within one run**: Parallel `access=write` fan-out (e.g., `plan -> [impl_core, impl_web]` + `plan ~> [...]`) is supported for disjoint modules—SimpleFlow automatically injects an Owned-Paths split contract into the upstream coordinator and concurrent-sibling constraints into each write worker.
- **Across separate runs**: Concurrent read-only runs share `--cwd`; concurrent write-capable runs must use separate `git worktree` directories via `--cwd <worktree>`.
