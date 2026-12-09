import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { SimpleFlowRunner } from "../src/engine/index.js";
import { parseFlowScript, validateFlowGraph } from "../src/dsl/index.js";
import { ProviderRegistry, type DriverInvokeRequest, type DriverInvokeResult, type ProviderDriver } from "../src/providers/index.js";
import { loadConfig, loadLenses } from "../src/store/index.js";

let prevHome: string | undefined;
let testHome: string;
before(() => {
  prevHome = process.env.SIMPLEFLOW_HOME;
  testHome = mkdtempSync(join(tmpdir(), "sf-test-home-"));
  process.env.SIMPLEFLOW_HOME = testHome;
});
after(() => {
  if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
  else process.env.SIMPLEFLOW_HOME = prevHome;
  rmSync(testHome, { recursive: true, force: true });
});

test("runner: executes check-fix-review-gate graph with Gate -> revise -> saveNoteAsLens -> approve", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-runner-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const s1 = await runner.startRun({
      flowRef: "check-fix-review-gate",
      cwd: dir,
      input: { task: "Implement feature X" },
    });

    assert.equal(s1.status, "WAITING_HUMAN");
    assert.equal(s1.pendingGate?.stepId, "human_gate");
    assert.equal(s1.pendingGate?.iteration, 1);
    assert.equal(s1.steps.implement?.status, "COMPLETED");
    assert.equal(s1.steps.check_gate?.status, "COMPLETED");
    assert.equal(s1.steps.revise, undefined);
    assert.equal(s1.steps.synth?.status, "COMPLETED");

    const s2 = await runner.resumeRun(s1.runId, {
      action: "revise",
      selectedItemIds: ["F1"],
      humanNote: "Keep stateless; only fix input validation.",
      saveNoteAsLens: {
        id: "gate-saved-lens",
        name: "Prefer Stateless Simplicity",
        tags: ["architecture"],
      },
    });

    assert.equal(s2.status, "WAITING_HUMAN");
    assert.equal(s2.pendingGate?.iteration, 2);
    assert.equal(s2.steps.revise?.status, "COMPLETED");
    assert.equal(s2.steps.revise?.sessionMode, "resume");
    assert.equal(
      s2.steps.revise?.sessionId,
      s1.steps.implement?.sessionId,
      "revise must inherit sessionId from implement"
    );

    const lenses = loadLenses({ cwd: dir });
    assert.ok(lenses.some((l) => l.id === "gate-saved-lens"));

    const s3 = await runner.resumeRun(s1.runId, {
      action: "approve",
      selectedItemIds: [],
    });

    assert.equal(s3.status, "COMPLETED");
    assert.equal(s3.cursor.nodeVisitCounts.synth, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner: handles unequal fan-out/fan-in deferral, edge.max cap, max_steps cap, and inline lenses", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-graph-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const faninScript = `flow fanin-order
lens inline-rule "Inline Rule" tags=[audit] "Check invariants."
node start agent lenses=[inline-rule] "Start"
node fast agent readonly "Fast"
node slow1 agent readonly "Slow 1"
node slow2 agent readonly "Slow 2"
node synth synthesize from=[fast, slow2]

start -> [fast, slow1]
slow1 -> slow2
[fast, slow2] -> synth
`;
    const res = await runner.startRun({ script: faninScript, cwd: dir });
    assert.equal(res.status, "COMPLETED");
    assert.deepEqual(res.cursor.executionOrder, ["start", "fast", "slow1", "slow2", "synth"]);
    assert.equal(res.cursor.nodeVisitCounts.synth, 1);

    const cappedLoopScript = `flow capped-loop
node a agent "Ping"
node b agent "Pong"
a -> b
b -> a max=2
`;
    const loopRes = await runner.startRun({ script: cappedLoopScript, cwd: dir });
    assert.equal(loopRes.status, "COMPLETED");
    assert.equal(loopRes.cursor.nodeVisitCounts.a, 3);
    assert.equal(loopRes.cursor.nodeVisitCounts.b, 3);

    const tooManyStepsScript = `flow max-steps-test
max_steps 3
node a agent "Ping"
node b agent "Pong"
a -> b
b -> a max=5
`;
    const failed = await runner.startRun({ script: tooManyStepsScript, cwd: dir });
    assert.equal(failed.status, "FAILED");
    assert.match(failed.error ?? "", /max_steps/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner: supports fallback output_schema extraction, forkAndRun, and stepOverrides", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-fork-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const extractScript = `flow extract-flow
node plan agent schema=JsonObject "Produce targets list"
node audit agent readonly "Audit {{steps.plan.data.items}}"
plan -> audit
`;
    const extracted = await runner.startRun({
      script: extractScript,
      cwd: dir,
      mockScript: {
        plan: { text: "Prose requiring extraction" },
        plan__extract: { data: { items: ["alpha", "beta"] } },
      },
    });
    assert.equal(extracted.status, "COMPLETED");
    assert.deepEqual(extracted.steps.plan?.data, { items: ["alpha", "beta"] });

    const paused = await runner.startRun({
      flowRef: "check-fix-review-gate",
      cwd: dir,
      input: { task: "Verify overrides" },
      stepOverrides: {
        rev_arch: {
          lenses: ["spec-completeness-audit"],
          inject: "Focus on API contracts.",
        },
      },
    });
    assert.equal(paused.status, "WAITING_HUMAN");
    assert.equal(paused.steps.rev_arch?.status, "COMPLETED");
    assert.equal(paused.steps.rev_reliability?.status, "COMPLETED");

    const forked = await runner.forkAndRun(paused.runId, "synth");
    assert.equal(forked.status, "WAITING_HUMAN");
    assert.equal(forked.forkedFrom?.stepId, "synth");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner: supports custom gate actions, non-synthesize upstream context, and scoped gate feedback injection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-gate-scope-"));
  try {
    const promptsByStep = new Map<string, string>();
    const capturingDriver: ProviderDriver = {
      id: "mock",
      kind: "mock",
      capabilities: { tier: "cli", supportsResume: true, supportsFork: true, supportsStreaming: false },
      async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
        promptsByStep.set(req.stepId, req.prompt);
        return {
          providerId: req.providerId,
          text: `Output from ${req.stepId}`,
          sessionId: `sess-${req.stepId}`,
          durationMs: 1,
        };
      },
    };
    const registry = new ProviderRegistry(loadConfig(dir));
    registry.register(capturingDriver);

    const script = `flow plan-choice "Plan -> Custom Gate -> Scoped Downstream"
lens extra-check "Extra Check" tags=[audit] "Verify extra invariant."

node propose agent "Propose Option A and Option B"
node plan_gate gate actions=[option_a, option_b, abort] "Pick an option"
node build_a agent "Build Option A"
node build_b agent "Build Option B"
node follow_up agent readonly "Follow-up after {{steps.plan_gate.action}}"

propose -> plan_gate
plan_gate -> build_a when="steps.plan_gate.action == 'option_a'" label="Option A"
plan_gate -> build_b when="steps.plan_gate.action == 'option_b'" label="Option B"
build_b -> follow_up
`;

    const runner = new SimpleFlowRunner(dir, { registry });
    const paused = await runner.startRun({ script, cwd: dir });

    assert.equal(paused.status, "WAITING_HUMAN");
    assert.deepEqual(paused.pendingGate?.allowedActions, ["option_a", "option_b", "abort"]);
    assert.equal(paused.pendingGate?.review, undefined);
    assert.equal(paused.pendingGate?.upstream?.length, 1);
    assert.equal(paused.pendingGate?.upstream?.[0]?.stepId, "propose");
    assert.match(paused.pendingGate?.upstream?.[0]?.summary ?? "", /Output from propose/);
    assert.ok(paused.pendingGate?.upstream?.[0]?.artifactPath);
    assert.equal(paused.pendingGate?.routes?.length, 2);
    assert.equal(paused.pendingGate?.routes?.[1]?.to, "build_b");

    const done = await runner.resumeRun(paused.runId, {
      action: "option_b",
      selectedItemIds: [],
      humanNote: "Use Option B and keep API surface minimal.",
      extraLenses: ["extra-check"],
    });

    assert.equal(done.status, "COMPLETED");
    assert.equal(done.steps.build_a, undefined);
    assert.equal(done.steps.build_b?.status, "COMPLETED");
    assert.equal(done.steps.follow_up?.status, "COMPLETED");

    const buildBPrompt = promptsByStep.get("build_b") ?? "";
    const followUpPrompt = promptsByStep.get("follow_up") ?? "";
    assert.match(buildBPrompt, /Use Option B and keep API surface minimal\./);
    assert.match(buildBPrompt, /Verify extra invariant\./);
    assert.doesNotMatch(followUpPrompt, /Use Option B and keep API surface minimal\./);
    assert.doesNotMatch(followUpPrompt, /Verify extra invariant\./);
    assert.match(followUpPrompt, /Follow-up after option_b/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner & validator: visits.<unvisited_node> defaults to 0 across loops/forks and unknown visits.<id> fails validation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-visits-zero-"));
  try {
    const script = `flow check-fix-escape "Check Fix Escape"

node check_pkg check cmd=["${process.execPath}", "-e", "process.exit(1)"]
node fix_pkg agent provider=mock "Fix package"
node failed_report agent provider=mock "Report failure"

check_pkg -> fix_pkg when="!steps.check_pkg.ok && visits.fix_pkg < 2" max=5
fix_pkg -> check_pkg max=5
check_pkg -> failed_report when="!steps.check_pkg.ok && visits.fix_pkg >= 2"
check_pkg ~> [fix_pkg, failed_report]
`;
    const flow = parseFlowScript(script);
    const validRes = validateFlowGraph(flow, []);
    assert.equal(validRes.ok, true);
    assert.equal(validRes.warnings.length, 0, "valid downstream visits.<nodeId> must emit 0 false warnings");

    const runner = new SimpleFlowRunner(dir);
    const done = await runner.startRun({ script, cwd: dir });
    assert.equal(done.status, "COMPLETED");
    assert.equal(done.cursor.nodeVisitCounts.fix_pkg, 2);
    assert.equal(done.cursor.nodeVisitCounts.check_pkg, 3);
    assert.equal(done.steps.failed_report?.status, "COMPLETED");
    assert.deepEqual(done.cursor.executionOrder, [
      "check_pkg",
      "fix_pkg",
      "check_pkg",
      "fix_pkg",
      "check_pkg",
      "failed_report",
    ]);

    // Forking at a gate whose outgoing edge checks visits.<unvisited_node> < 2 also defaults visits to 0
    const forkScript = `flow visits-fork
node start agent provider=mock "Start"
node next_step agent provider=mock "Next"
node fallback agent provider=mock "Fallback"
start -> next_step when="visits.next_step < 1"
start -> fallback when="visits.next_step >= 1"
`;
    const baseRun = await runner.startRun({ script: forkScript, cwd: dir });
    assert.equal(baseRun.status, "COMPLETED");
    assert.equal(baseRun.steps.next_step?.status, "COMPLETED");
    assert.equal(baseRun.steps.fallback, undefined);

    const forkedRun = await runner.forkAndRun(baseRun.runId, "start");
    assert.equal(forkedRun.status, "COMPLETED");
    assert.equal(forkedRun.steps.next_step?.status, "COMPLETED");
    assert.equal(forkedRun.steps.fallback, undefined);

    // Static validation rejects typo in visits.<unknown_node>
    const badVisitsFlow = parseFlowScript(`flow bad-visits
node check_pkg check cmd=["${process.execPath}", "-e", "process.exit(1)"]
node fix_pkg agent provider=mock "Fix"
check_pkg -> fix_pkg when="!steps.check_pkg.ok && visits.fix_pkg_typo < 3"
`);
    const badRes = validateFlowGraph(badVisitsFlow, []);
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      assert.ok(badRes.errors.some((e) => e.includes("visits.fix_pkg_typo")));
    }

    // String literals mentioning "visits.fake" must not trigger false validation errors
    const stringLiteralFlow = parseFlowScript(`flow literal-visits
node a agent provider=mock "A"
node b agent provider=mock "B"
a -> b when="steps.a.outputText != 'visits.not_a_node'"
`);
    const litRes = validateFlowGraph(stringLiteralFlow, []);
    assert.equal(litRes.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
