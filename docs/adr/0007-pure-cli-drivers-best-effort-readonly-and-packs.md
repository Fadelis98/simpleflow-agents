# ADR 0007: Pure-CLI Provider Architecture, Best-Effort `readonly`, and Directory Packs

> **Document class**: Fact (accepted architectural record; amend status if superseded rather than deleting).

- **Date**: 2026-12-07
- **Status**: Accepted (amends provider tiering in [ADR 0001](0001-core-architecture.md) and `readonly` flags in [ADR 0005](0005-node-access-and-context-edges.md))

## Context

Production cross-vendor orchestration revealed three friction points:
1. Maintaining separate direct HTTP API drivers (`tier: "api"` for `openai`, `anthropic`, `gemini`) duplicated auth/gateway setup already managed by installed coding-agent CLIs (`claude`, `codex`, `pi`, `agy`) and caused onboarding confusion.
2. Restricting `claude` `readonly` to `Read,Glob,Grep` (blocking `Bash`) prevented reviewers from running `git diff`, `git log`, or test inspection commands, while `pi` and `antigravity` (`agy`) lacked real NDJSON parsers and access-tier mappings.
3. Teams sharing domain-specific Flows and Lenses across repositories needed lightweight namespaced grouping and static validation without introducing a package manager or lockfile.

## Decision

1. **Pure Coding-Agent CLI Orchestrator**: Remove `tier: "api"` HTTP drivers (`openai`, `anthropic`, `gemini`), `ApiProviderConfigSchema`, and API key env probing. Keep `defaultDecisionProvider` (defaulting to `defaultCodingProvider` when omitted) so `synthesize` runs cleanly on any CLI provider (`claude`, `pi`, `antigravity`, or `codex` with `access=readonly`).
2. **4 Verified CLI Drivers & Best-Effort `readonly`**: Keep the 3-tier `none | readonly | write` model with no OS/container wrapper:
   - `claude`: `readonly` passes `--tools Read,Glob,Grep,Bash --allowedTools Read,Glob,Grep,Bash --strict-mcp-config` + concise `/tmp`-only workspace constraint (disallowing `Edit`/`Write`/`NotebookEdit` and omitting `writeArgs`).
   - `codex`: retains native `-s read-only` / `-s workspace-write` and S5-2 liveness-first timeouts (`timeoutMs: 0`, `idleTimeoutMs: 1_800_000`), and passes `-c approval_policy="never"` by default for headless runs (unless caller configures an explicit approval policy via `--ask-for-approval`/`-a`/`--full-auto`/`--dangerously-bypass-approvals-and-sandbox`/`--yolo`/`-c approval_policy=...`).
     - *Amendment (2026-12-09, non-zero exit diagnostics)*: All 4 CLI drivers (`codex`, `claude`, `antigravity`, `pi`) format non-zero exit failures via shared `formatCliExitError()`, prioritizing structured `stdout` JSONL/NDJSON error events (`turn.failed`, `result.is_error`, `result.status`/`denied_actions`, `error`/`errorMessage`) ahead of concise non-duplicate `stderr` tails so startup warnings never mask upstream `429`/`403`/provider errors.
   - `pi`: supports `none` (`--no-tools`), `readonly` (`--tools read,bash,grep,find,ls` + constraint), `write`, real `pi --mode json` NDJSON parsing, `--session`, and `--fork`.
   - `antigravity` (`agy`, env `AGY_BIN`): supports `readonly` (`--settings '{"permissions":{"allow":["read_file","command"],"deny":["write_file","edit_file"]}}'` + `/tmp`-only workspace constraint), `none` (`--settings '{"permissions":{"deny":["read_file","write_file","edit_file","command"]}}'` + `NO-EDIT CONSTRAINT`), `write` (`--mode auto`), `--resume`, fork degradation, and `--output-format stream-json`.
     - *Amendment (2026-12-09)*: Replaced `--mode plan` with `--settings` permission policies because `agy --mode plan` forces `permission_mode=request-review`, auto-denying outside-workspace `read_file` and `command` (`git diff`) in headless print mode and returning empty responses. Added `denied_actions` detection plus fail-fast empty-response checks across all 4 CLI drivers and engine executors (`executeAgent` / `executeSynthesize`).
     - *Amendment (2026-12-09, linked worktrees)*: When `access=readonly` runs inside a linked `git worktree` (detected via `git rev-parse --git-common-dir --show-toplevel` with `GIT_*` env isolation), `AntigravityCliDriver` appends `read_file(<commonDir>)` and `read_file(<toplevel>/.git)` to `--settings` `permissions.allow` so `agy`'s OS sandbox mounts `<git-common-dir>` read-only without using `--add-dir` (which sorts workspace dirs alphabetically and hijacks `pwd`). `access=none` remains strictly deny-all.
   - *Amendment (2026-12-14, stdin prompt transport)*: All 4 CLI drivers pass prompts over `stdin` instead of `argv` (`claude -p --output-format stream-json --verbose`, `codex exec ... -` / `resume <id> -`, `pi --mode json ... -p`, and `agy --output-format stream-json` without `-p` using default `--input-format text`) via `spawnStreamingCli({ stdin })` with `EPIPE`/`ERR_STREAM_DESTROYED` protection, preventing Linux `MAX_ARG_STRLEN` (128 KiB) `spawn E2BIG` failures on large multi-node synthesis prompts (>200 KiB).
3. **Lightweight Directory Packs & `simpleflow lint`**: Extend `loadFlows`/`loadLenses` to scan optional `packs/<pack-name>/{flows,lenses}/` under both global and project scopes (tagged `pack?: string`, filterable via `list --pack`), and provide `simpleflow lint [path... | --all] [--json]` reusing core parser/validator/access checks.
4. **`RunLocator` CLI Wiring & Index Hygiene**: `inspect`, `status`, `retry`, and `resume` auto-resolve `<runId>` via `RunLocator` when `--cwd` is omitted; `runs-index.jsonl` cleanly populates `startedAt`, `finishedAt`, and `error` without `null` placeholders.

## Alternatives Considered & Rejected

- **Adding a 4th access tier (`readonly-exec`) or container sandbox**: Rejected as unnecessary complexity over pragmatic best-effort `readonly` + post-hoc git dirty-tree verification.
- **Manifest/lockfile pack registry**: Rejected in favor of zero-config directory conventions (`packs/<pack-name>/{flows,lenses}/`).

## Revisit Conditions

- Revisit if a lightweight non-CLI model runner becomes required in CI environments where no coding agent CLI is installed.
