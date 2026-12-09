import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import {
  collectDryRunSteps,
  FlowSchema,
  formatFlowScript,
  LegacyFlowSnapshotError,
  loadFlows,
  parseFlowScript,
  RunStateCorruptError,
  RunStore,
  SimpleFlowRunner,
  validateFlowGraph,
  type RunEvent,
} from "../src/index.js";

let prevHome: string | undefined;
let testHome: string;
before(() => {
  prevHome = process.env.SIMPLEFLOW_HOME;
  testHome = mkdtempSync(join(tmpdir(), "sf-check-home-"));
  process.env.SIMPLEFLOW_HOME = testHome;
});
after(() => {
  if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
  else process.env.SIMPLEFLOW_HOME = prevHome;
  rmSync(testHome, { recursive: true, force: true });
});

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "sf-check-test-"));
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

test("check node: .sf parser and formatter round-trip", () => {
  const sha = "a".repeat(64);
  const src = `flow check-demo "Check Demo"

node verify check name="Run Check" cmd=["node", "{{pack.resources}}/check.mjs", "--strict"] sha256="${sha}" timeout=5000 schema=JsonObject at=100,120
node fix agent provider=mock "Fix it"

verify -> fix when="steps.verify.ok == false"
`;
  const flow = parseFlowScript(src);
  assert.equal(flow.nodes[0]?.kind, "check");
  assert.deepEqual(flow.nodes[0]?.cmd, ["node", "{{pack.resources}}/check.mjs", "--strict"]);
  assert.equal(flow.nodes[0]?.sha256, sha);
  assert.equal(flow.nodes[0]?.timeout_ms, 5000);
  assert.equal(flow.nodes[0]?.output_schema, "JsonObject");

  const formatted = formatFlowScript(flow);
  const reparsed = parseFlowScript(formatted);
  assert.deepEqual(reparsed.nodes[0]?.cmd, flow.nodes[0]?.cmd);
  assert.equal(reparsed.nodes[0]?.sha256, flow.nodes[0]?.sha256);
});

test("check node: validateFlowGraph errors and CHECK_UNGUARDED_OUTGOING warning", () => {
  const invalidFlow = parseFlowScript(`flow bad-check
node c check
node a agent provider=mock "hi"
a ~> c
`);
  const invalidRes = validateFlowGraph(invalidFlow, []);
  assert.equal(invalidRes.ok, false);
  if (!invalidRes.ok) {
    assert.ok(invalidRes.errors.some((e) => e.includes("must specify a non-empty 'cmd'")));
    assert.ok(invalidRes.errors.some((e) => e.includes("cannot target check node 'c'")));
  }

  const unguardedFlow = parseFlowScript(`flow unguarded-check
node c check cmd=["node", "-e", "process.exit(0)"]
node a agent provider=mock "hi"
c -> a
`);
  const warnRes = validateFlowGraph(unguardedFlow, []);
  assert.equal(warnRes.ok, true);
  assert.ok(warnRes.warnings.some((w) => w.code === "CHECK_UNGUARDED_OUTGOING"));
});

test("check node: loadFlows attaches resourcesDir for packs/<name>/resources/", async () => {
  await withTempDir((dir) => {
    const packFlows = join(dir, ".simpleflow", "packs", "qa", "flows");
    const packRes = join(dir, ".simpleflow", "packs", "qa", "resources");
    mkdirSync(packFlows, { recursive: true });
    mkdirSync(packRes, { recursive: true });
    writeFileSync(
      join(packFlows, "pack-check.sf"),
      `flow pack-check\nnode c check cmd=["node", "{{pack.resources}}/ok.mjs"]\n`
    );

    const flows = loadFlows({ cwd: dir, homeDir: join(dir, "home") });
    const found = flows.find((f) => f.id === "pack-check");
    assert.ok(found);
    assert.equal(found.pack, "qa");
    assert.equal(found.resourcesDir, packRes);

    const dry = collectDryRunSteps(found, () => ({ kind: "mock" }), {
      codingProvider: "mock",
      decisionProvider: "mock",
    });
    assert.deepEqual(dry[0]?.cmd, ["node", "{{pack.resources}}/ok.mjs"]);
  });
});

test("check node: executeCheck exit 0, non-zero loop, JSON data, sha256, retry, and timeout", async () => {
  await withTempDir(async (dir) => {
    const scriptPath = join(dir, "check.cjs");
    const scriptBody = `
      const fs = require("node:fs");
      const flag = process.argv[2];
      if (fs.existsSync(flag)) {
        console.log(JSON.stringify({ passed: true, count: 1 }));
        process.exit(0);
      } else {
        fs.writeFileSync(flag, "fixed");
        console.log(JSON.stringify({ passed: false, count: 0 }));
        process.exit(2);
      }
    `;
    writeFileSync(scriptPath, scriptBody);
    const sha = createHash("sha256").update(scriptBody).digest("hex");
    const flagPath = join(dir, "fixed.flag");

    const flow = parseFlowScript(`flow check-loop
node run_check check cmd=["node", "${scriptPath}", "${flagPath}"] sha256="${sha}" schema=JsonObject
node fix agent provider=mock "Fix issue"
node done agent provider=mock "All good"
run_check -> fix when="steps.run_check.exitCode != 0" max=2
fix -> run_check max=2
run_check -> done when="steps.run_check.ok == true && steps.run_check.data.passed == true"
run_check ~> done
`);

    const runner = new SimpleFlowRunner(dir);
    const events: RunEvent[] = [];
    const state = await runner.startRun({
      flow,
      cwd: dir,
      onEvent: (e) => events.push(e),
    });

    assert.equal(state.status, "COMPLETED");
    assert.equal(state.steps.run_check?.ok, true);
    assert.equal(state.steps.run_check?.exitCode, 0);
    assert.deepEqual(state.steps.run_check?.data, { passed: true, count: 1 });
    assert.equal(state.steps.fix?.status, "COMPLETED");
    assert.equal(state.steps.done?.status, "COMPLETED");
    assert.ok(state.steps.run_check?.artifactPath?.includes("run_check-iter2"));
    assert.equal(existsSync(state.steps.run_check?.artifactPath ?? ""), true);
    const metaPath = state.steps.run_check!.artifactPath!.replace(/output\.txt$/, "meta.json");
    assert.equal(existsSync(metaPath), true);
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { exitCode?: number; ok?: boolean };
    assert.equal(meta.exitCode, 0);
    assert.equal(meta.ok, true);

    // F2: verify step.completed events carry ok & exitCode for both non-zero and zero exits
    const checkCompletedEvents = events.filter(
      (e): e is Extract<RunEvent, { type: "step.completed" }> =>
        e.type === "step.completed" && e.stepId === "run_check"
    );
    assert.equal(checkCompletedEvents.length, 2);
    assert.equal(checkCompletedEvents[0]?.ok, false);
    assert.equal(checkCompletedEvents[0]?.exitCode, 2);
    assert.equal(checkCompletedEvents[1]?.ok, true);
    assert.equal(checkCompletedEvents[1]?.exitCode, 0);

    // sha256 mismatch fail-closed
    const badShaFlow = parseFlowScript(`flow bad-sha
node c check cmd=["node", "${scriptPath}"] sha256="${"0".repeat(64)}"
`);
    const badState = await runner.startRun({ flow: badShaFlow, cwd: dir });
    assert.equal(badState.status, "FAILED");
    assert.equal(badState.steps.c?.status, "FAILED");
    assert.match(badState.steps.c?.error ?? "", /sha256 mismatch/);

    // retry a failed check step (after fixing the missing script)
    const missingScript = join(dir, "later.mjs");
    const retryFlow = parseFlowScript(`flow retry-check
node c check cmd=["node", "${missingScript}"] sha256="${createHash("sha256").update("process.exit(0);\n").digest("hex")}"
`);
    const failedRetry = await runner.startRun({ flow: retryFlow, cwd: dir });
    assert.equal(failedRetry.status, "FAILED");
    writeFileSync(missingScript, "process.exit(0);\n");
    const retried = await runner.retryRun(failedRetry.runId, { mode: "resume" });
    assert.equal(retried.status, "COMPLETED");
    assert.equal(retried.steps.c?.ok, true);

    // timeout fail-closed
    const timeoutFlow = parseFlowScript(`flow timeout-check
node c check cmd=["node", "-e", "setTimeout(() => {}, 5000)"] timeout=100
`);
    const timeoutState = await runner.startRun({ flow: timeoutFlow, cwd: dir });
    assert.equal(timeoutState.status, "FAILED");
    assert.equal(timeoutState.steps.c?.status, "FAILED");
    assert.match(timeoutState.steps.c?.error ?? "", /timed out/i);
  });
});

test("check node (F3): sha256 on directory (EISDIR) and agent extractStructuredOutput failure mark step FAILED and emit step.failed", async () => {
  await withTempDir(async (dir) => {
    const runner = new SimpleFlowRunner(dir);
    const subDir = join(dir, "a-dir");
    mkdirSync(subDir, { recursive: true });

    const dirShaFlow = parseFlowScript(`flow eisdir-check
node c check cmd=["${subDir}"] sha256="${"0".repeat(64)}"
`);
    const dirEvents: RunEvent[] = [];
    const dirState = await runner.startRun({
      flow: dirShaFlow,
      cwd: dir,
      onEvent: (e) => dirEvents.push(e),
    });
    assert.equal(dirState.status, "FAILED");
    assert.equal(dirState.steps.c?.status, "FAILED", "step must never remain RUNNING on EISDIR");
    assert.match(dirState.steps.c?.error ?? "", /sha256 verification failed/i);
    assert.ok(
      dirEvents.some((e) => e.type === "step.failed" && e.stepId === "c"),
      "must emit step.failed on EISDIR"
    );

    // Agent extractStructuredOutput failure also marks step FAILED and emits step.failed
    const badSchemaFlow = parseFlowScript(`flow bad-extract
node a agent provider=mock schema=JsonObject "Return JSON"
`);
    const extractEvents: RunEvent[] = [];
    const extractState = await runner.startRun({
      flow: badSchemaFlow,
      cwd: dir,
      mockScript: {
        a: { text: "plain non-json text" },
        a__extract: { text: "still not json" },
      },
      onEvent: (e) => extractEvents.push(e),
    });
    assert.equal(extractState.status, "FAILED");
    assert.equal(extractState.steps.a?.status, "FAILED");
    assert.match(extractState.steps.a?.error ?? "", /Failed to extract valid structured output/i);
    assert.ok(
      extractEvents.some((e) => e.type === "step.failed" && e.stepId === "a"),
      "must emit step.failed when extractStructuredOutput fails"
    );
  });
});

test("legacy snapshot (F1) & strict FlowSchema (F6): clear ADR 0009 diagnostic on persisted probe runs and strict JSON rejection", async () => {
  await withTempDir(async (dir) => {
    const store = new RunStore(dir);
    const runId = "run-legacy-probe-001";
    const now = new Date().toISOString();
    store.createRunDir(runId);
    store.writeFlowSnapshot(
      runId,
      'flow old-flow "Old Flow"\nnode impl agent "Do work"\nnode p probe readonly allow_noop "Check"\nimpl -> p\n'
    );
    store.writeState({
      runId,
      flowId: "old-flow",
      flowName: "Old Flow",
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
        impl: {
          id: "impl",
          type: "agent",
          status: "FAILED",
          startedAt: now,
          completedAt: now,
          error: "interrupted",
        },
      },
      createdAt: now,
      updatedAt: now,
    });

    const runner = new SimpleFlowRunner(dir);
    await assert.rejects(
      () => runner.retryRun(runId, { mode: "fresh" }),
      (err: unknown) =>
        err instanceof LegacyFlowSnapshotError &&
        err.code === "LEGACY_PROBE_SNAPSHOT" &&
        err.runId === runId &&
        /ADR 0009/.test(err.message) &&
        /agent readonly mode=resume/.test(err.message)
    );

    // Persisted state.json with a legacy probe step record also raises LegacyFlowSnapshotError
    const legacyStateRunId = "run-legacy-state-002";
    const legacyDir = store.createRunDir(legacyStateRunId);
    writeFileSync(
      join(legacyDir, "state.json"),
      JSON.stringify({
        runId: legacyStateRunId,
        flowId: "old-flow",
        flowName: "Old Flow",
        cwd: dir,
        status: "COMPLETED",
        input: {},
        extraLenses: [],
        cursor: {
          readyQueue: [],
          edgeFireCounts: {},
          nodeVisitCounts: {},
          totalStepsExecuted: 1,
          executionOrder: ["p"],
          pendingGateInjections: {},
        },
        steps: { p: { id: "p", type: "probe", status: "COMPLETED", startedAt: now } },
        createdAt: now,
        updatedAt: now,
      }),
      "utf8"
    );
    assert.throws(
      () => store.loadState(legacyStateRunId),
      (err: unknown) => err instanceof LegacyFlowSnapshotError && err.runId === legacyStateRunId
    );

    // Truncated/corrupt state.json raises RunStateCorruptError (distinct from RunNotFoundError)
    const corruptRunId = "run-corrupt-003";
    const corruptDir = store.createRunDir(corruptRunId);
    writeFileSync(join(corruptDir, "state.json"), "{ truncated json", "utf8");
    assert.throws(
      () => store.loadState(corruptRunId),
      (err: unknown) => err instanceof RunStateCorruptError && err.code === "RUN_STATE_CORRUPT"
    );

    // F6: FlowSchema strictly rejects removed allow_noop attribute on JSON nodes
    const strictCheck = FlowSchema.safeParse({
      id: "json-flow",
      name: "JSON Flow",
      nodes: [{ id: "a", kind: "agent", prompt: "Hi", allow_noop: true }],
      edges: [],
    });
    assert.equal(strictCheck.success, false);
    if (!strictCheck.success) {
      assert.ok(strictCheck.error.issues.some((i) => /allow_noop|Unrecognized/i.test(i.message)));
    }
  });
});
