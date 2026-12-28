import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "../../../..");
const CLI_BIN = resolve(REPO_ROOT, "packages/cli/dist/index.js");
const EXAMPLE_PACK_DIR = join(REPO_ROOT, "examples", "packs", "release-readiness-audit");
const EXAMPLE_FLOW = join(EXAMPLE_PACK_DIR, "flows", "release-readiness-audit.sf");
const PREFLIGHT_SCRIPT = join(EXAMPLE_PACK_DIR, "resources", "preflight_facts.py");
const RENDER_SCRIPT = join(EXAMPLE_PACK_DIR, "resources", "render_report.py");

function runCli(args: string[], opts: { cwd?: string; home: string; env?: Record<string, string | undefined> }) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SIMPLEFLOW_HOME: opts.home,
  };
  delete env.SIMPLEFLOW_ROOT;
  if (opts.env) {
    for (const [k, v] of Object.entries(opts.env)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env,
  });
}

test("v0.3.0: pr-deep-review-with-elevation dry-runs cleanly and runs end-to-end in mock mode", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-v030-elevation-"));
  const home = join(tmp, "home");
  const repo = join(tmp, "repo");
  mkdirSync(repo, { recursive: true });
  try {
    const dry = runCli(
      [
        "run",
        "--flow",
        "pr-deep-review-with-elevation",
        "--provider",
        "mock",
        "--decision-provider",
        "mock",
        "--cwd",
        repo,
        "--input-json",
        '{"task":"Audit runtime wiring and fault paths"}',
        "--dry-run",
        "--json",
      ],
      { cwd: repo, home }
    );
    assert.equal(dry.status, 0, dry.stderr || dry.stdout);
    const dryJson = JSON.parse(dry.stdout) as {
      ok: boolean;
      data: { warnings: unknown[]; steps: Array<{ id: string }> };
    };
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.data.warnings.length, 0, JSON.stringify(dryJson.data.warnings));
    assert.deepEqual(
      dryJson.data.steps.map((s) => s.id),
      ["rev_wiring", "rev_faults", "rev_ergonomics", "rev_boundedness", "arch_elevation", "synth"]
    );

    const runRes = runCli(
      [
        "run",
        "--flow",
        "pr-deep-review-with-elevation",
        "--provider",
        "mock",
        "--decision-provider",
        "mock",
        "--cwd",
        repo,
        "--input-json",
        '{"task":"Audit runtime wiring and fault paths"}',
        "--quiet",
        "--json",
      ],
      { cwd: repo, home }
    );
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
    const runJson = JSON.parse(runRes.stdout) as {
      ok: boolean;
      status: string;
      outputs: Record<string, { status: string; lenses?: string[]; data?: { verdict?: string } }>;
    };
    assert.equal(runJson.ok, true);
    assert.equal(runJson.status, "COMPLETED");
    for (const id of ["rev_wiring", "rev_faults", "rev_ergonomics", "rev_boundedness", "arch_elevation", "synth"]) {
      assert.equal(runJson.outputs[id]?.status, "COMPLETED", `step ${id} must complete`);
    }
    assert.ok(runJson.outputs.arch_elevation?.lenses?.includes("architectural-elevation-and-anti-patch-stacking"));
    assert.ok(runJson.outputs.rev_wiring?.lenses?.includes("runtime-perspective-and-wiring-audit"));
    assert.ok(typeof runJson.outputs.synth?.data?.verdict === "string");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.3.0: release-readiness-audit pack lints, exports with bundled lenses, runs e2e, and fails closed end-to-end on invalid synthesis or failed preflight", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-v030-pack-"));
  const home = join(tmp, "home");
  const sampleRepo = join(tmp, "sample-project");
  mkdirSync(join(sampleRepo, "tests"), { recursive: true });
  mkdirSync(join(sampleRepo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(sampleRepo, "README.md"), "# Sample Project\n", "utf8");
  writeFileSync(join(sampleRepo, "LICENSE"), "MIT\n", "utf8");
  writeFileSync(join(sampleRepo, "CHANGELOG.md"), "# Changelog\n", "utf8");
  writeFileSync(join(sampleRepo, "package.json"), '{"name":"sample","version":"1.0.0"}\n', "utf8");
  writeFileSync(join(sampleRepo, "tests", "smoke.test.js"), "console.log('ok');\n", "utf8");
  writeFileSync(join(sampleRepo, ".github", "workflows", "ci.yml"), "name: CI\n", "utf8");

  let unreadableRoot: string | undefined;
  try {
    // 1. Static lint passes with 0 errors and 0 warnings
    const lintRes = runCli(["lint", EXAMPLE_FLOW, "--cwd", sampleRepo, "--json"], { cwd: sampleRepo, home });
    assert.equal(lintRes.status, 0, lintRes.stderr || lintRes.stdout);
    const lintJson = JSON.parse(lintRes.stdout) as {
      ok: boolean;
      data: { errorCount: number; warningCount: number; findings: unknown[] };
    };
    assert.equal(lintJson.ok, true);
    assert.equal(lintJson.data.errorCount, 0);
    assert.equal(lintJson.data.warningCount, 0, JSON.stringify(lintJson.data.findings));

    // 2. export --bundle-lenses bundles all 4 pack-local lenses and notes external {{pack.resources}}
    const exportRes = runCli(["export", "--flow", EXAMPLE_FLOW, "--bundle-lenses", "--cwd", sampleRepo, "--json"], {
      cwd: sampleRepo,
      home,
    });
    assert.equal(exportRes.status, 0, exportRes.stderr || exportRes.stdout);
    const exportJson = JSON.parse(exportRes.stdout) as {
      ok: boolean;
      data: { flowId: string; bundledLenses: boolean; notes?: string[]; script: string };
    };
    assert.equal(exportJson.ok, true);
    assert.equal(exportJson.data.flowId, "release-readiness-audit");
    assert.equal(exportJson.data.bundledLenses, true);
    for (const lensId of [
      "release-docs-qa",
      "engineering-quality-audit",
      "adversarial-contract-audit",
      "release-report-synthesis",
    ]) {
      assert.match(exportJson.data.script, new RegExp(`lens ${lensId}\\b`));
    }
    assert.ok(exportJson.data.notes?.some((n) => n.includes("{{pack.resources}}")));

    // Export --bundle-lenses fails fast when a referenced lens does not exist
    const brokenFlowPath = join(tmp, "missing-lens.sf");
    writeFileSync(brokenFlowPath, 'flow broken-export\nnode a agent readonly lenses=[no-such-lens] "Hi"\n', "utf8");
    const badExportRes = runCli(["export", "--flow", brokenFlowPath, "--bundle-lenses", "--cwd", sampleRepo, "--json"], {
      cwd: sampleRepo,
      home,
    });
    assert.equal(badExportRes.status, 1, "export --bundle-lenses must fail fast on missing lens");
    assert.match(badExportRes.stdout, /no-such-lens/);

    // 3. End-to-end execution with explicit --provider mock --decision-provider mock
    const runRes = runCli(
      [
        "run",
        "--flow",
        EXAMPLE_FLOW,
        "--provider",
        "mock",
        "--decision-provider",
        "mock",
        "--cwd",
        sampleRepo,
        "--input-json",
        '{"task":"Verify release readiness for sample-project"}',
        "--quiet",
        "--json",
      ],
      { cwd: sampleRepo, home }
    );
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
    const runJson = JSON.parse(runRes.stdout) as {
      ok: boolean;
      status: string;
      outputs: {
        preflight_facts?: {
          status: string;
          ok?: boolean;
          exitCode?: number;
          data?: {
            partial?: boolean;
            skippedPaths?: unknown[];
            fileCount?: number;
            artifacts?: { hasReadme?: boolean; hasLicense?: boolean; hasChangelog?: boolean; hasTests?: boolean; hasCi?: boolean };
          };
        };
        audit_docs_release?: { status: string; lenses?: string[] };
        audit_engineering?: { status: string; lenses?: string[] };
        audit_contracts?: { status: string; lenses?: string[] };
        synth?: { status: string; data?: { verdict?: string } };
        render_report?: {
          status: string;
          ok?: boolean;
          exitCode?: number;
          data?: {
            ok?: boolean;
            validated?: boolean;
            verdict?: string;
            jsonReportPath?: string;
            markdownReportPath?: string;
          };
        };
      };
    };

    assert.equal(runJson.ok, true);
    assert.equal(runJson.status, "COMPLETED");
    assert.equal(runJson.outputs.preflight_facts?.ok, true);
    assert.equal(runJson.outputs.preflight_facts?.exitCode, 0);
    assert.equal(runJson.outputs.preflight_facts?.data?.partial, false);
    assert.deepEqual(runJson.outputs.preflight_facts?.data?.skippedPaths, []);
    assert.equal(runJson.outputs.preflight_facts?.data?.fileCount, 6);
    assert.equal(runJson.outputs.preflight_facts?.data?.artifacts?.hasReadme, true);
    assert.equal(runJson.outputs.preflight_facts?.data?.artifacts?.hasLicense, true);
    assert.equal(runJson.outputs.preflight_facts?.data?.artifacts?.hasChangelog, true);
    assert.equal(runJson.outputs.preflight_facts?.data?.artifacts?.hasTests, true);
    assert.equal(runJson.outputs.preflight_facts?.data?.artifacts?.hasCi, true);

    assert.deepEqual(runJson.outputs.audit_docs_release?.lenses, ["release-docs-qa"]);
    assert.deepEqual(runJson.outputs.audit_engineering?.lenses, ["engineering-quality-audit"]);
    assert.deepEqual(runJson.outputs.audit_contracts?.lenses, ["adversarial-contract-audit"]);
    assert.equal(runJson.outputs.synth?.status, "COMPLETED");

    const render = runJson.outputs.render_report;
    assert.equal(render?.status, "COMPLETED");
    assert.equal(render?.ok, true);
    assert.equal(render?.data?.validated, true);
    const jsonPath = render?.data?.jsonReportPath;
    const mdPath = render?.data?.markdownReportPath;
    assert.ok(jsonPath && existsSync(jsonPath), `missing audit_report.json at ${jsonPath}`);
    assert.ok(mdPath && existsSync(mdPath), `missing audit_report.md at ${mdPath}`);

    const renderedJson = JSON.parse(readFileSync(jsonPath, "utf8")) as {
      validated: boolean;
      verdict: string;
      preflight: { fileCount: number };
    };
    assert.equal(renderedJson.validated, true);
    assert.equal(renderedJson.verdict, runJson.outputs.synth?.data?.verdict);
    assert.equal(renderedJson.preflight.fileCount, 6);

    const renderedMd = readFileSync(mdPath, "utf8");
    assert.match(renderedMd, /# Release Readiness Audit Report/);
    assert.match(renderedMd, /Deterministic Preflight Facts/);
    assert.match(renderedMd, /Files Scanned \| 6/);

    // 4. Real end-to-end negative control via `simpleflow run`: rejected audit (nit in actionable) fails run with exit 1
    const badSynthMock = JSON.stringify({
      synth: {
        data: {
          verdict: "MINOR_FIX",
          summary: "Contains forbidden nit inside actionable",
          actionable: [
            {
              id: "N1",
              title: "Nitpick",
              detail: "Minor style tweak",
              severity: "nit",
              sources: ["audit_docs_release"],
            },
          ],
          tradeoffs: [],
          scopeRisks: [],
          noopNotes: [],
        },
      },
    });
    const rejectedRun = runCli(
      [
        "run",
        "--flow",
        EXAMPLE_FLOW,
        "--provider",
        "mock",
        "--decision-provider",
        "mock",
        "--cwd",
        sampleRepo,
        "--input-json",
        '{"task":"Negative control rejected synthesis"}',
        "--quiet",
        "--json",
      ],
      { cwd: sampleRepo, home, env: { SIMPLEFLOW_MOCK_SCRIPT: badSynthMock } }
    );
    assert.equal(rejectedRun.status, 1, "simpleflow run must exit 1 when render_report rejects synthesis schema");
    const rejectedJson = JSON.parse(rejectedRun.stdout) as {
      ok: boolean;
      status: string;
      outputs: { render_report?: { status: string; data?: unknown } };
    };
    assert.equal(rejectedJson.ok, false);
    assert.equal(rejectedJson.status, "FAILED");
    assert.equal(rejectedJson.outputs.render_report?.status, "FAILED");
    assert.equal(rejectedJson.outputs.render_report?.data, undefined);

    // Direct render_report.py negative control confirms stderr-only JSON diagnostics and empty stdout
    const badStatePath = join(tmp, "bad-state.json");
    const badOutDir = join(tmp, "bad-out");
    writeFileSync(
      badStatePath,
      JSON.stringify({ runId: "run-neg", flowId: "release-readiness-audit", steps: { synth: JSON.parse(badSynthMock).synth } }),
      "utf8"
    );
    const negScript = spawnSync("python3", [RENDER_SCRIPT, "--state-json", badStatePath, "--out-dir", badOutDir], {
      encoding: "utf8",
    });
    assert.equal(negScript.status, 1);
    assert.equal(negScript.stdout.trim(), "", "failed render_report.py must keep stdout empty");
    const negErr = JSON.parse(negScript.stderr) as { ok: boolean; validated: boolean; errors: string[] };
    assert.equal(negErr.ok, false);
    assert.equal(negErr.validated, false);
    assert.ok(negErr.errors.some((e) => /zero-nit actionable/i.test(e)));
    assert.equal(existsSync(join(badOutDir, "audit_report.json")), false);

    // 5. Real end-to-end negative control via `simpleflow run`: unreadable target root fails preflight_facts with exit 1
    if (process.getuid && process.getuid() !== 0) {
      unreadableRoot = join(tmp, "unreadable-root");
      const externalRunsDir = join(tmp, "external-runs");
      mkdirSync(unreadableRoot, { recursive: true });
      mkdirSync(externalRunsDir, { recursive: true });
      // Mode 0o111 (execute-only): searchable so chdir/cwd succeeds, unreadable so iterdir() fails closed
      chmodSync(unreadableRoot, 0o111);
      const failedPreflightRun = runCli(
        [
          "run",
          "--flow",
          EXAMPLE_FLOW,
          "--provider",
          "mock",
          "--decision-provider",
          "mock",
          "--cwd",
          unreadableRoot,
          "--input-json",
          '{"task":"Negative control unreadable repo root"}',
          "--quiet",
          "--json",
        ],
        { cwd: REPO_ROOT, home, env: { SIMPLEFLOW_RUNS_DIR: externalRunsDir } }
      );
      assert.equal(failedPreflightRun.status, 1, "simpleflow run must exit 1 when preflight_facts fails on unreadable root");
      const failPfJson = JSON.parse(failedPreflightRun.stdout) as {
        ok: boolean;
        status: string;
        outputs: { preflight_facts?: { status: string }; audit_docs_release?: unknown };
      };
      assert.equal(failPfJson.ok, false);
      assert.equal(failPfJson.status, "FAILED");
      assert.equal(failPfJson.outputs.preflight_facts?.status, "FAILED");
      assert.equal(failPfJson.outputs.audit_docs_release, undefined);
    }
  } finally {
    if (unreadableRoot && existsSync(unreadableRoot)) {
      chmodSync(unreadableRoot, 0o755);
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.3.0: preflight_facts.py reports partial/skippedPaths on unreadable subdirs and broken symlinks, and counts valid symlinked top-level files", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-v030-preflight-"));
  const repo = join(tmp, "repo");
  const blockedDir = join(repo, "restricted");
  mkdirSync(join(repo, "docs"), { recursive: true });
  mkdirSync(blockedDir, { recursive: true });
  writeFileSync(join(repo, "docs", "overview.md"), "# Overview\n", "utf8");
  symlinkSync(join("docs", "overview.md"), join(repo, "README.md"));
  symlinkSync("missing-target.txt", join(repo, "broken-link.txt"));

  try {
    // Missing target root writes structured JSON error to stderr with empty stdout
    const missingRoot = spawnSync("python3", [PREFLIGHT_SCRIPT, "--target", join(tmp, "does-not-exist")], {
      encoding: "utf8",
    });
    assert.equal(missingRoot.status, 1);
    assert.equal(missingRoot.stdout.trim(), "", "failed preflight_facts.py must keep stdout empty");
    const missingErr = JSON.parse(missingRoot.stderr) as { ok: boolean; error: string };
    assert.equal(missingErr.ok, false);
    assert.match(missingErr.error, /does not exist/i);

    if (process.getuid && process.getuid() !== 0) {
      chmodSync(blockedDir, 0o000);
    }

    const res = spawnSync("python3", [PREFLIGHT_SCRIPT, "--target", repo], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const facts = JSON.parse(res.stdout) as {
      ok: boolean;
      partial: boolean;
      skippedPaths: Array<{ path: string; reason: string }>;
      artifacts: { hasReadme: boolean; readmeFiles: string[] };
    };
    assert.equal(facts.ok, true);
    assert.equal(facts.partial, true);
    assert.equal(facts.artifacts.hasReadme, true, "valid symlinked top-level README.md must be counted");
    assert.deepEqual(facts.artifacts.readmeFiles, ["README.md"]);
    assert.ok(
      facts.skippedPaths.some((s) => s.path === "broken-link.txt"),
      `expected broken-link.txt in skippedPaths: ${JSON.stringify(facts.skippedPaths)}`
    );
    if (process.getuid && process.getuid() !== 0) {
      assert.ok(
        facts.skippedPaths.some((s) => s.path === "restricted"),
        `expected restricted dir in skippedPaths: ${JSON.stringify(facts.skippedPaths)}`
      );
    }
  } finally {
    if (existsSync(blockedDir)) {
      chmodSync(blockedDir, 0o755);
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});
