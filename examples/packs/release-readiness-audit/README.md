# Release Readiness Audit — Official SimpleFlow Example Pack

A self-contained, runnable directory pack demonstrating two high-leverage SimpleFlow workflow patterns:

1. **Double-Ended Deterministic `check` Sandwich**:
   - **Front `check` (`preflight_facts`)**: Runs a stdlib-only Python script (`resources/preflight_facts.py`) to extract exact, deterministic repository facts (file counts, extension distribution, README/LICENSE/CHANGELOG/test/CI presence, largest files, plus transparent `partial` / `skippedPaths` reporting on unreadable subpaths or broken symlinks) so LLM auditors do not waste tokens counting files or guessing repo layout.
   - **Middle Blind Audit + Zero-Tool Synthesis**: Fans out to 3 independent read-only audit roles in parallel (`audit_docs_release`, `audit_engineering`, `audit_contracts`), then merges findings in a zero-tool `synthesize` (`access=none`, `schema=JsonObject`) node.
   - **Tail `check` (`render_report`)**: Runs a stdlib-only Python script (`resources/render_report.py`) that strictly validates the synthesized JSON schema (fail-closed to `stderr` + exit `1` on missing fields, invalid verdicts, or `nit` items inside `actionable`, causing `simpleflow run` to exit non-zero) and deterministically renders both `audit_report.json` and `audit_report.md`—removing Markdown formatting and file-writing burden from LLMs.
2. **Single Parameterized Multi-Vendor Flow**:
   - One `.sf` file leaves provider selection unpinned (inheriting your configured defaults or CLI `--provider` / `--decision-provider` flags), so you can switch cleanly between zero-key `mock`, single-CLI, and 2-vendor runs without duplicating `.sf` files—or install the pack and pin per-node `provider=` for 3-vendor specialization.

## Graph Topology

```text
preflight_facts (check, JsonObject)
   │  when="steps.preflight_facts.ok"  (+ preflight_facts ~> auditors & synth)
   ├──▶ audit_docs_release  (agent, readonly)
   ├──▶ audit_engineering   (agent, readonly)
   └──▶ audit_contracts     (agent, readonly)
            │
            ▼
         synth (synthesize, access=none, schema=JsonObject)
            │
            ▼
      render_report (check, JsonObject -> audit_report.json + audit_report.md)
```

## Pack Contents

```text
examples/packs/release-readiness-audit/
├── pack.yaml
├── README.md
├── flows/
│   └── release-readiness-audit.sf
├── lenses/
│   ├── release-docs-qa.yaml
│   ├── engineering-quality-audit.yaml
│   ├── adversarial-contract-audit.yaml
│   └── release-report-synthesis.yaml
└── resources/
    ├── preflight_facts.py
    └── render_report.py
```

## Quickstart Commands

> **Path note**: The relative `examples/packs/...` paths below assume your shell is in the SimpleFlow repository checkout (or extracted release bundle root). When invoking from another directory, pass the absolute path to `release-readiness-audit.sf` (or install the pack into `~/.simpleflow/packs/` as shown in step 3).

### 1. Static Lint & Dry-Run X-Ray

Verify the pack's `.sf` syntax, pack-local lenses, `{{pack.resources}}` script paths, and `check` edge guards before spending any tokens:

```bash
simpleflow lint examples/packs/release-readiness-audit/flows/release-readiness-audit.sf

simpleflow run \
  --flow examples/packs/release-readiness-audit/flows/release-readiness-audit.sf \
  --provider mock \
  --decision-provider mock \
  --cwd /path/to/target-repo \
  --input-json '{"task":"Audit repository readiness for upcoming release"}' \
  --dry-run
```

### 2. End-to-End Smoke Run (Zero API Keys — Mock Mode)

Run the entire double-ended `check` sandwich end-to-end with explicit `--provider mock --decision-provider mock` (executes real `preflight_facts.py`, mock blind audit roles, mock JSON synthesis, and real `render_report.py` strict validation + Markdown/JSON rendering):

```bash
simpleflow run \
  --flow examples/packs/release-readiness-audit/flows/release-readiness-audit.sf \
  --provider mock \
  --decision-provider mock \
  --cwd /path/to/target-repo \
  --input-json '{"task":"Smoke test release readiness audit"}' \
  --json
```

Inspect the rendered report paths returned in `outputs.render_report.data` (`jsonReportPath` and `markdownReportPath`). By default, SimpleFlow writes run state and step artifacts under `<target-repo>/.simpleflow/runs/` (set `SIMPLEFLOW_RUNS_DIR=/path/to/runs` if you prefer to keep run artifacts completely outside the target repository).

### 3. Switch Providers Without Duplicating `.sf` Files

- **Single-CLI mode** (e.g. `claude`, `qwen`, `dsh`, `pi`, or `antigravity`):
  ```bash
  simpleflow run \
    --flow examples/packs/release-readiness-audit/flows/release-readiness-audit.sf \
    --provider claude \
    --decision-provider claude \
    --cwd /path/to/target-repo \
    --input-json '{"task":"Audit v1.0 release readiness"}'
  ```

- **2-vendor mode** (e.g. `codex` OS-sandboxed read-only auditors + `claude` zero-tool synthesis):
  ```bash
  simpleflow run \
    --flow examples/packs/release-readiness-audit/flows/release-readiness-audit.sf \
    --provider codex \
    --decision-provider claude \
    --cwd /path/to/target-repo \
    --input-json '{"task":"Audit v1.0 release readiness"}'
  ```

- **3-vendor specialization (install as a directory pack)**:
  Copy this directory into `~/.simpleflow/packs/release-readiness-audit/` (global) or `<repo>/.simpleflow/packs/release-readiness-audit/` (project), assign distinct `provider=` attributes on `audit_docs_release`, `audit_engineering`, and `audit_contracts` (for example `antigravity`, `claude`, and `codex`), and invoke by pack flow ID with an explicit zero-tool `--decision-provider`:
  ```bash
  mkdir -p ~/.simpleflow/packs
  cp -R examples/packs/release-readiness-audit ~/.simpleflow/packs/release-readiness-audit
  simpleflow list --pack release-readiness-audit
  simpleflow run \
    --flow release-readiness-audit \
    --decision-provider claude \
    --cwd /path/to/target-repo \
    --input-json '{"task":"Audit v1.0 release readiness"}'
  ```

- **Exporting with bundled lenses**:
  `simpleflow export --flow examples/packs/release-readiness-audit/flows/release-readiness-audit.sf --bundle-lenses` inlines all 4 pack-local lenses into the exported `.sf` script (note that external `{{pack.resources}}` Python scripts remain external pack assets).

## Strict Output Validation Contract

`resources/render_report.py` validates `steps.synth` fail-closed (writing structured errors to `stderr`, keeping `stdout` empty, and exiting `1` so SimpleFlow fails the `render_report` `schema=JsonObject` step and exits `1`):

- `verdict`: one of `PASS | MINOR_FIX | NEEDS_HUMAN_TRADEOFF | MAJOR_REWORK`
- `summary`: non-empty string
- `actionable`, `tradeoffs`, `scopeRisks`: arrays of structured findings (`id`, `title`, `detail`, `severity` in `blocker | suggestion | nit`, non-empty `sources[]`)
- **Zero-nit `actionable` enforcement**: any `severity: "nit"` finding placed in `actionable` fails validation
- `noopNotes`: array of non-empty strings

When validation passes, `render_report.py` writes `audit_report.json` and `audit_report.md` into `$SIMPLEFLOW_STEP_DIR` (combining deterministic preflight facts with validated synthesis results).
