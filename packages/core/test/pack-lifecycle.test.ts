import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import {
  bundleFlowWithLenses,
  loadConfig,
  loadFlowByRef,
  loadLenses,
  loadLensesForFlow,
  mergeFlowPackLenses,
  parseFlowScript,
  ProviderRegistry,
  SimpleFlowRunner,
  type DriverInvokeRequest,
  type DriverInvokeResult,
  type ProviderDriver,
} from "../src/index.js";

let prevHome: string | undefined;
let testHome: string;
before(() => {
  prevHome = process.env.SIMPLEFLOW_HOME;
  testHome = mkdtempSync(join(tmpdir(), "sf-pack-lifecycle-home-"));
  process.env.SIMPLEFLOW_HOME = testHome;
});
after(() => {
  if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
  else process.env.SIMPLEFLOW_HOME = prevHome;
  rmSync(testHome, { recursive: true, force: true });
});

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "sf-pack-lifecycle-"));
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

test("pack flow: pack & resourcesDir survive retryRun, resumeRun, forkAndRun, agent prompts, direct file load, and legacy state.json fallback", async () => {
  await withTempDir(async (dir) => {
    const packFlows = join(dir, ".simpleflow", "packs", "pqc-qa", "flows");
    const packRes = join(dir, ".simpleflow", "packs", "pqc-qa", "resources");
    mkdirSync(packFlows, { recursive: true });
    mkdirSync(packRes, { recursive: true });

    const scriptBody = [
      'const resDir = process.env.SIMPLEFLOW_PACK_RESOURCES || "";',
      'console.log(JSON.stringify({ ok: true, resDir }));',
      "process.exit(0);",
      "",
    ].join("\n");
    const scriptSha = createHash("sha256").update(scriptBody).digest("hex");
    const scriptPath = join(packRes, "verify.cjs");
    const flowPath = join(packFlows, "pack-lifecycle.sf");
    writeFileSync(
      flowPath,
      `flow pack-lifecycle "Pack Lifecycle"

node prep agent provider=mock "Prep resources={{pack.resources}} name={{pack.name}}"
node check_one check cmd=["node", "{{pack.resources}}/verify.cjs"] sha256="${scriptSha}" schema=JsonObject
node review_gate gate actions=[approve, abort] "Approve?"
node check_two check cmd=["node", "{{pack.resources}}/verify.cjs"] sha256="${scriptSha}" schema=JsonObject

prep -> check_one
check_one -> review_gate when="steps.check_one.ok"
review_gate -> check_two when="steps.review_gate.action == 'approve'"
`,
      "utf8"
    );

    // Direct path loading also resolves pack metadata via shared helper
    const directLoaded = loadFlowByRef(flowPath, { cwd: dir });
    assert.equal(directLoaded.pack, "pqc-qa");
    assert.equal(directLoaded.resourcesDir, packRes);

    const capturedPrompts: string[] = [];
    const capturingDriver: ProviderDriver = {
      id: "mock",
      kind: "mock",
      capabilities: { tier: "cli", supportsResume: true, supportsFork: true, supportsStreaming: false },
      async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
        capturedPrompts.push(req.prompt);
        return {
          providerId: req.providerId,
          text: `done:${req.stepId}`,
          sessionId: `sess-${req.stepId}`,
          durationMs: 1,
        };
      },
    };
    const registry = new ProviderRegistry(loadConfig(dir));
    registry.register(capturingDriver);
    const runner = new SimpleFlowRunner(dir, { registry });

    // 1. Initial run fails intentionally at check_one because verify.cjs does not exist yet
    const failed = await runner.startRun({ flowRef: "pack-lifecycle", cwd: dir });
    assert.equal(failed.status, "FAILED");
    assert.equal(failed.flowPack, "pqc-qa");
    assert.equal(failed.flowResourcesDir, packRes);
    assert.match(failed.steps.check_one?.error ?? "", /could not resolve script file/);
    assert.ok(
      capturedPrompts[0]?.includes(`resources=${packRes}`) && capturedPrompts[0]?.includes("name=pqc-qa"),
      "agent prompt must interpolate {{pack.resources}} and {{pack.name}}"
    );

    // 2. Materialize script and retryRun -> pack & resourcesDir preserved for {{pack.resources}} + sha256 + env
    writeFileSync(scriptPath, scriptBody, "utf8");
    const afterRetry = await runner.retryRun(failed.runId, { mode: "fresh" });
    assert.equal(afterRetry.status, "WAITING_HUMAN");
    assert.equal(afterRetry.pendingGate?.stepId, "review_gate");
    assert.equal(afterRetry.steps.check_one?.ok, true);
    assert.deepEqual(afterRetry.steps.check_one?.data, { ok: true, resDir: packRes });

    // 3. resumeRun across gate -> pack & resourcesDir preserved for check_two
    const afterResume = await runner.resumeRun(afterRetry.runId, {
      action: "approve",
      selectedItemIds: [],
    });
    assert.equal(afterResume.status, "COMPLETED");
    assert.equal(afterResume.steps.check_two?.ok, true);
    assert.deepEqual(afterResume.steps.check_two?.data, { ok: true, resDir: packRes });

    // 4. forkAndRun from prep -> forked run preserves flowPack/flowResourcesDir and passes check_one
    const forked = await runner.forkAndRun(afterResume.runId, "prep");
    assert.equal(forked.status, "WAITING_HUMAN");
    assert.equal(forked.flowPack, "pqc-qa");
    assert.equal(forked.flowResourcesDir, packRes);
    assert.equal(forked.steps.check_one?.ok, true);
    assert.deepEqual(forked.steps.check_one?.data, { ok: true, resDir: packRes });

    // 5. Legacy state.json fallback (no flowPack/flowResourcesDir persisted, only flowFilePath)
    const store = runner.getRunStore();
    const legacyRunId = "run-legacy-pack-001";
    const legacyState = store.loadState(afterResume.runId);
    const { flowPack: _dropPack, flowResourcesDir: _dropRes, ...strippedBase } = legacyState;
    const legacyFailedState = {
      ...strippedBase,
      runId: legacyRunId,
      status: "FAILED" as const,
      currentStep: "check_one",
      error: "simulated failure before retry",
      pendingGate: undefined,
      cursor: {
        ...legacyState.cursor,
        readyQueue: [],
        edgeFireCounts: { "prep->check_one": 1 },
        nodeVisitCounts: { prep: 1, check_one: 1 },
        executionOrder: ["prep"],
        totalStepsExecuted: 2,
      },
      steps: {
        prep: legacyState.steps.prep!,
        check_one: {
          ...legacyState.steps.check_one!,
          status: "FAILED" as const,
          ok: undefined,
          exitCode: undefined,
          error: "simulated failure",
        },
      },
    };
    store.createRunDir(legacyRunId);
    store.writeFlowSnapshot(legacyRunId, store.loadFlowSnapshot(afterResume.runId)!);
    store.writeState(legacyFailedState);

    const legacyRetried = await runner.retryRun(legacyRunId, { mode: "fresh" });
    assert.equal(legacyRetried.status, "WAITING_HUMAN");
    assert.equal(legacyRetried.steps.check_one?.ok, true);
    assert.deepEqual(legacyRetried.steps.check_one?.data, { ok: true, resDir: packRes });

    // Forking from a legacy state.json lacking flowPack/flowResourcesDir also recovers & persists them
    const legacyForked = await runner.forkAndRun(legacyRunId, "prep");
    assert.equal(legacyForked.status, "WAITING_HUMAN");
    assert.equal(legacyForked.flowPack, "pqc-qa");
    assert.equal(legacyForked.flowResourcesDir, packRes);
    assert.equal(legacyForked.steps.check_one?.ok, true);
  });
});

test("pack lenses: flow's own sibling pack beats unrelated/stale installed packs, while standalone overrides win; bundleFlowWithLenses fails fast on missing lenses", async () => {
  await withTempDir((dir) => {
    const fakeHome = join(dir, "home");
    const repo = join(dir, "repo");
    const externalPackDir = join(dir, "examples", "packs", "audit-pack");
    const externalFlowsDir = join(externalPackDir, "flows");
    const externalLensesDir = join(externalPackDir, "lenses");
    const staleOtherPackLenses = join(fakeHome, "packs", "unrelated-pack", "lenses");
    const staleSamePackLenses = join(fakeHome, "packs", "audit-pack", "lenses");

    mkdirSync(repo, { recursive: true });
    mkdirSync(externalFlowsDir, { recursive: true });
    mkdirSync(externalLensesDir, { recursive: true });
    mkdirSync(staleOtherPackLenses, { recursive: true });
    mkdirSync(staleSamePackLenses, { recursive: true });

    const writeLens = (filePath: string, prompt: string) => {
      writeFileSync(
        filePath,
        `id: shared-pack-lens\nname: Shared Lens\ntags: [audit]\ndescription: Test lens\nprompt: ${prompt}\n`,
        "utf8"
      );
    };

    writeLens(join(staleOtherPackLenses, "shared-pack-lens.yaml"), "STALE_UNRELATED_PACK");
    writeLens(join(staleSamePackLenses, "shared-pack-lens.yaml"), "STALE_INSTALLED_SAME_PACK");
    writeLens(join(externalLensesDir, "shared-pack-lens.yaml"), "FLOW_OWN_SIBLING_PACK");

    const flowPath = join(externalFlowsDir, "audit.sf");
    writeFileSync(
      flowPath,
      'flow audit-flow "Audit"\nnode a agent readonly lenses=[shared-pack-lens] "Inspect"\n',
      "utf8"
    );

    const flow = loadFlowByRef(flowPath, { cwd: repo });

    // 1. Flow's own sibling pack lens beats both unrelated and stale installed packs
    const resolved = loadLensesForFlow(flow, { cwd: repo, homeDir: fakeHome });
    assert.equal(resolved.find((l) => l.id === "shared-pack-lens")?.prompt.trim(), "FLOW_OWN_SIBLING_PACK");

    const merged = mergeFlowPackLenses(loadLenses({ cwd: repo, homeDir: fakeHome }), flow);
    assert.equal(merged.find((l) => l.id === "shared-pack-lens")?.prompt.trim(), "FLOW_OWN_SIBLING_PACK");

    // 2. Standalone global override (~/.simpleflow/lenses/) deliberately wins over pack lens
    const globalStandalone = join(fakeHome, "lenses");
    mkdirSync(globalStandalone, { recursive: true });
    writeLens(join(globalStandalone, "shared-pack-lens.yaml"), "STANDALONE_GLOBAL_OVERRIDE");
    const withGlobalOverride = loadLensesForFlow(flow, { cwd: repo, homeDir: fakeHome });
    assert.equal(
      withGlobalOverride.find((l) => l.id === "shared-pack-lens")?.prompt.trim(),
      "STANDALONE_GLOBAL_OVERRIDE"
    );

    // 3. Standalone project override (<repo>/.simpleflow/lenses/) has highest precedence
    const projectStandalone = join(repo, ".simpleflow", "lenses");
    mkdirSync(projectStandalone, { recursive: true });
    writeLens(join(projectStandalone, "shared-pack-lens.yaml"), "STANDALONE_PROJECT_OVERRIDE");
    const withProjectOverride = loadLensesForFlow(flow, { cwd: repo, homeDir: fakeHome });
    assert.equal(
      withProjectOverride.find((l) => l.id === "shared-pack-lens")?.prompt.trim(),
      "STANDALONE_PROJECT_OVERRIDE"
    );

    // 4. bundleFlowWithLenses succeeds when lenses exist and fails fast when a referenced lens is missing
    const bundled = bundleFlowWithLenses(flow, resolved);
    assert.match(bundled, /lens shared-pack-lens/);
    assert.match(bundled, /FLOW_OWN_SIBLING_PACK/);

    const missingFlow = parseFlowScript(
      'flow missing-lens-flow\nnode a agent readonly lenses=[does-not-exist] "Inspect"\n'
    );
    assert.throws(
      () => bundleFlowWithLenses(missingFlow, resolved),
      /Cannot bundle lenses for flow 'missing-lens-flow': missing referenced lens\(es\): \[does-not-exist\]/
    );
  });
});
