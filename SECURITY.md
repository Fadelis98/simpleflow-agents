# Security Policy

## Execution & Permission Model

SimpleFlow orchestrates local coding agent CLIs (`claude`, `codex`, `pi`) and decision LLM APIs. Because coding agents can read and modify files in your workspace, SimpleFlow enforces defense-in-depth guardrails:

- **Node `access` Enforcement (`none | readonly | write`)**:
  - `synthesize` nodes default to `access=none` (no workspace tools).
  - `probe` nodes and `readonly` `agent` nodes default to `access=readonly`.
  - **Driver enforcement matrix**:
    - `claude`: enforces `none` (`--tools ""`), `readonly` (`--tools Read,Glob,Grep` + `--strict-mcp-config`), and `write` fail-closed at the CLI flag level.
    - `codex`: enforces `readonly` (`-s read-only`) and `write` (`-s workspace-write`) at the sandbox level, and rejects `access=none` fail-closed.
    - `pi`: rejects `access=none` fail-closed, and treats `readonly` as **best-effort / advisory (prompt-level)** rather than CLI-sandbox enforced. If you require hard OS/tool-level read-only isolation, use `claude` or `codex`, or configure an external sandbox in your `pi` provider config.
  - Write-only CLI flags belong in provider `writeArgs`, never `extraArgs`; preflight checks reject conflicting flags before execution.
- **No Dynamic Code Evaluation (`SEC001`)**:
  - `when="..."` conditions are evaluated by a custom safe expression parser in `packages/core`—never `eval()` or `new Function()`.
- **Credential Hygiene**:
  - API keys are read from exported environment variables referenced by `apiKeyEnv` (never stored verbatim in presets or run logs; SimpleFlow does not auto-load `.env` files).
  - `simpleflow doctor` reports only whether an API key environment variable is `SET` or `unset` and never prints secret values.
- **Loopback-Only Control Server by Default (No Built-In Auth)**:
  - The local HTTP/SSE control server (`simpleflow ui` / `simpleflow-server`) exposes mutating endpoints (workspace registration, config/flow/lens edits, run execution, Human Gate submission) **without authentication**.
  - Both the CLI and server **refuse non-loopback `--host` values by default** (only `127.0.0.1`, `localhost`, `::1`, or `127.*` are permitted without opt-in).
  - Binding to a non-loopback address requires passing `--allow-non-loopback` explicitly and emits a loud security warning. Only use `--allow-non-loopback` behind a trusted authenticated reverse proxy or private tunnel.

## Reporting a Vulnerability

If you discover a security vulnerability (such as sandbox bypass in a driver, path traversal in the local server or run store, or unintended secret disclosure):

1. **Do not open a public GitHub issue** with exploit details.
2. Report it privately via GitHub Security Advisories on [Fadelis98/simpleflow-agents](https://github.com/Fadelis98/simpleflow-agents/security/advisories).
3. Include reproduction steps, affected version/commit, and expected vs actual behavior.
