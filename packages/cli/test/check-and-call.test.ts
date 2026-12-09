import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");

let testHome: string;
before(() => {
  testHome = mkdtempSync(join(tmpdir(), "sf-cli-check-call-home-"));
});
after(() => {
  rmSync(testHome, { recursive: true, force: true });
});

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: "utf8",
    env: { ...process.env, SIMPLEFLOW_HOME: testHome },
  });
}

test("cli: check node exposes ok/exitCode in run envelope and progress, call fails fast on invalid session flags, and legacy probe snapshot reports ADR 0009", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-f128-"));
  try {
    // F2: failing check surfaces ok=false & exitCode=3 in --json envelope and text progress
    const checkScript = `flow check-vis
node c check cmd=["${process.execPath}", "-e", "process.exit(3)"]
`;
    const checkRes = runCli(["run", "--script", checkScript, "--cwd", dir, "--progress", "text", "--json"]);
    assert.equal(checkRes.status, 0, checkRes.stderr || checkRes.stdout);
    const checkEnv = JSON.parse(checkRes.stdout) as {
      ok: boolean;
      outputs: Record<string, { ok?: boolean; exitCode?: number }>;
    };
    assert.equal(checkEnv.outputs.c?.ok, false);
    assert.equal(checkEnv.outputs.c?.exitCode, 3);
    assert.match(checkRes.stderr, /FAIL \(exit 3\)/);

    // F8: call agent fails fast on --session-id with fresh (default) or --mode fork without --session-id
    const badSessionFresh = runCli([
      "call",
      "agent",
      "--cwd",
      dir,
      "--session-id",
      "prior-123",
      "--prompt",
      "Continue",
      "--json",
    ]);
    assert.equal(badSessionFresh.status, 1);
    assert.match(badSessionFresh.stdout, /--session-id.*--mode fresh/);

    const badForkNoSession = runCli([
      "call",
      "agent",
      "--cwd",
      dir,
      "--mode",
      "fork",
      "--prompt",
      "Fork without session",
      "--json",
    ]);
    assert.equal(badForkNoSession.status, 1);
    assert.match(badForkNoSession.stdout, /--mode fork.*--session-id/);

    // F1: retry on persisted pre-ADR-0009 probe snapshot surfaces clear runId + ADR 0009 diagnostic
    const legacyRunId = "run-legacy-cli-001";
    const legacyDir = join(dir, ".simpleflow", "runs", legacyRunId);
    mkdirSync(legacyDir, { recursive: true });
    const now = new Date().toISOString();
    writeFileSync(
      join(legacyDir, "flow.sf"),
      'flow old-cli\nnode impl agent "Work"\nnode p probe readonly "Check"\nimpl -> p\n',
      "utf8"
    );
    writeFileSync(
      join(legacyDir, "state.json"),
      JSON.stringify({
        runId: legacyRunId,
        flowId: "old-cli",
        flowName: "old-cli",
        cwd: dir,
        status: "FAILED",
        input: {},
        extraLenses: [],
        currentStep: "impl",
        cursor: {
          readyQueue: [],
          edgeFireCounts: {},
          nodeVisitCounts: { impl: 1 },
          totalStepsExecuted: 1,
          executionOrder: ["impl"],
          pendingGateInjections: {},
        },
        steps: {
          impl: { id: "impl", type: "agent", status: "FAILED", startedAt: now, completedAt: now, error: "err" },
        },
        createdAt: now,
        updatedAt: now,
      }),
      "utf8"
    );
    const retryLegacy = runCli(["retry", legacyRunId, "--cwd", dir, "--json"]);
    assert.equal(retryLegacy.status, 1);
    assert.match(retryLegacy.stdout, /run-legacy-cli-001/);
    assert.match(retryLegacy.stdout, /ADR 0009/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: lint resolves direct pack flow path, rejects unknown visits.<id>, and resume --dry-run zero-defaults visits.<unvisited>", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-pack-visits-"));
  try {
    const packFlows = join(dir, ".simpleflow", "packs", "demo-pack", "flows");
    const packRes = join(dir, ".simpleflow", "packs", "demo-pack", "resources");
    mkdirSync(packFlows, { recursive: true });
    mkdirSync(packRes, { recursive: true });

    const scriptBody = "process.exit(0);\n";
    const sha = createHash("sha256").update(scriptBody).digest("hex");
    writeFileSync(join(packRes, "ok.mjs"), scriptBody, "utf8");

    const packFlowPath = join(packFlows, "pack-ok.sf");
    writeFileSync(
      packFlowPath,
      `flow pack-ok "Pack OK"
node check_pkg check cmd=["node", "{{pack.resources}}/ok.mjs"] sha256="${sha}"
node fix_pkg agent provider=mock "Fix"
node fail_report agent provider=mock "Fail"
check_pkg -> fix_pkg when="!steps.check_pkg.ok && visits.fix_pkg < 2" max=3
fix_pkg -> check_pkg max=3
check_pkg -> fail_report when="!steps.check_pkg.ok && visits.fix_pkg >= 2"
check_pkg ~> [fix_pkg, fail_report]
`,
      "utf8"
    );

    // Direct file path lint resolves {{pack.resources}} + sha256 and accepts valid downstream visits.fix_pkg with 0 errors/warnings
    const lintOk = runCli(["lint", packFlowPath, "--cwd", dir, "--json"]);
    assert.equal(lintOk.status, 0, lintOk.stderr || lintOk.stdout);
    const lintOkEnv = JSON.parse(lintOk.stdout) as { ok: boolean; data: { errorCount: number; warningCount: number } };
    assert.equal(lintOkEnv.ok, true);
    assert.equal(lintOkEnv.data.errorCount, 0);
    assert.equal(lintOkEnv.data.warningCount, 0);

    // Lint rejects visits.<unknown_node>
    const badVisitsPath = join(dir, "bad-visits.sf");
    writeFileSync(
      badVisitsPath,
      `flow bad-visits
node check_pkg check cmd=["${process.execPath}", "-e", "process.exit(1)"]
node fix_pkg agent provider=mock "Fix"
check_pkg -> fix_pkg when="!steps.check_pkg.ok && visits.ghost_node < 2"
`,
      "utf8"
    );
    const lintBad = runCli(["lint", badVisitsPath, "--cwd", dir, "--json"]);
    assert.equal(lintBad.status, 1);
    assert.match(lintBad.stdout, /visits\.ghost_node/);

    // resume --dry-run evaluates visits.<unvisited_downstream_node> as 0
    const gateFlowScript = `flow gate-visits
node g gate actions=[retry, abort] "Retry?"
node worker agent provider=mock "Work"
g -> worker when="steps.g.action == 'retry' && visits.worker < 2"
`;
    const runPaused = runCli(["run", "--script", gateFlowScript, "--cwd", dir, "--json"]);
    assert.equal(runPaused.status, 20, runPaused.stderr || runPaused.stdout);
    const pausedEnv = JSON.parse(runPaused.stdout) as { runId: string };

    const dryResume = runCli([
      "resume",
      pausedEnv.runId,
      "--cwd",
      dir,
      "--decision-json",
      '{"action":"retry","selectedItemIds":[]}',
      "--dry-run",
      "--json",
    ]);
    assert.equal(dryResume.status, 0, dryResume.stderr || dryResume.stdout);
    const dryEnv = JSON.parse(dryResume.stdout) as {
      ok: boolean;
      data: { predictedRoutes: Array<{ to: string }> };
    };
    assert.equal(dryEnv.ok, true);
    assert.deepEqual(
      dryEnv.data.predictedRoutes.map((r) => r.to),
      ["worker"]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
