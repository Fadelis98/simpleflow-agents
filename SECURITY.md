# Security Policy

## Execution & Permission Model

SimpleFlow orchestrates local coding agent CLIs (`claude`, `codex`, `pi`, `antigravity` via `agy`, `dsh` for DeepSeek Harness, `qwen` for Qwen Code, plus deterministic `mock`). Because coding agents can read and modify files in your workspace, SimpleFlow enforces defense-in-depth guardrails:

- **Node `access` Enforcement (`none | readonly | write`)**:
  - `synthesize` nodes default to `access=none` (no workspace tools).
  - `readonly` `agent` nodes default to `access=readonly`.
  - **Driver enforcement matrix**:
    - `claude`: enforces `none` (`--tools ""` + `--strict-mcp-config`), best-effort `readonly` (`--tools Read,Glob,Grep,Bash` + `--allowedTools` + `--strict-mcp-config` + read-only prompt constraint), and `write` (`writeArgs`).
    - `codex`: enforces `readonly` (`-s read-only`) and `write` (`-s workspace-write`) at the OS sandbox level, and rejects `access=none` fail-closed.
    - `pi`: enforces `none` (`--no-tools`), best-effort `readonly` (`--tools read,bash,grep,find,ls` + read-only prompt constraint), and `write` (`writeArgs`).
    - `antigravity` (`agy`): maps `none` and `readonly` to `--settings` permission policies with best-effort read-only/no-edit constraints, and `write` to `--mode auto` (`writeArgs`).
    - `dsh` (DeepSeek Harness): enforces `none` via `--permission-mode read-only --approval-policy never` plus a temporary per-invocation `--patch` disabling all 15 tool plugins (cleaned up in `finally`), `readonly` via `--permission-mode read-only --approval-policy never` + read-only prompt constraint, and `write` via `--permission-mode workspace-write --approval-policy never` (`writeArgs`).
    - `qwen` (Qwen Code): enforces hard zero-tool `none` (`--tools ""` + `--strict-mcp-config`), best-effort `readonly` (`--tools Read,Glob,Grep,Bash` + `--allowed-tools Read,Glob,Grep,Bash` + `--strict-mcp-config` + read-only prompt constraint), and `write` (`--permission-mode bypass_permissions` by default, or caller-supplied `writeArgs`).
    - If you require hard OS-level read-only isolation, use `codex` (`-s read-only`) or an external sandbox around the CLI provider.
  - Write-only CLI flags belong in provider `writeArgs`, never `extraArgs`; preflight checks reject conflicting flags before execution.
- **No Dynamic Code Evaluation (`SEC001`)**:
  - `when="..."` conditions are evaluated by a custom safe expression parser in `packages/core`—never `eval()` or `new Function()`.
- **Credential Hygiene**:
  - SimpleFlow delegates authentication to each installed CLI provider (`claude`, `codex`, `pi`, `agy`, `dsh`, `qwen`) and never stores raw API keys in presets, configs, or run logs (SimpleFlow does not auto-load `.env` files).
- **Loopback-Only Control Server by Default (No Built-In Auth)**:
  - The local HTTP/SSE control server (`simpleflow ui` / `simpleflow-server`) exposes mutating endpoints (workspace registration, config/flow/lens edits, run execution, Human Gate submission) **without authentication**.
  - Both the CLI and server **refuse non-loopback `--host` values by default** (only `127.0.0.1`, `localhost`, `::1`, or `127.*` are permitted without opt-in).
  - Binding to a non-loopback address requires passing `--allow-non-loopback` explicitly and emits a loud security warning. Only use `--allow-non-loopback` behind a trusted authenticated reverse proxy or private tunnel.

## Reporting a Vulnerability

If you discover a security vulnerability (such as sandbox bypass in a driver, path traversal in the local server or run store, or unintended secret disclosure):

1. **Do not open a public GitHub issue** with exploit details.
2. Report it privately via GitHub Security Advisories on [Fadelis98/simpleflow-agents](https://github.com/Fadelis98/simpleflow-agents/security/advisories).
3. Include reproduction steps, affected version/commit, and expected vs actual behavior.
