import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SimpleFlowRunner } from "../src/engine/index.js";
import { ProviderRegistry, type DriverInvokeRequest, type DriverInvokeResult, type ProviderDriver } from "../src/providers/index.js";
import { loadConfig, loadLenses } from "../src/store/index.js";

test("runner: executes implement-review-gate graph with Gate -> revise_resume -> saveNoteAsLens -> approve", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-runner-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const s1 = await runner.startRun({
      flowRef: "implement-review-gate",
      cwd: dir,
      input: { task: "Implement feature X" },
    });

    assert.equal(s1.status, "WAITING_HUMAN");
    assert.equal(s1.pendingGate?.stepId, "human_gate");
    assert.equal(s1.pendingGate?.iteration, 1);
    assert.equal(s1.steps.implement?.status, "COMPLETED");
    assert.equal(s1.steps.revise_resume, undefined);
    assert.equal(s1.steps.synth?.status, "COMPLETED");

    const s2 = await runner.resumeRun(s1.runId, {
      action: "revise_resume",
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
    assert.equal(s2.steps.revise_resume?.status, "COMPLETED");
    assert.equal(s2.steps.revise_resume?.sessionMode, "resume");
    assert.equal(
      s2.steps.revise_resume?.sessionId,
      s1.steps.implement?.sessionId,
      "revise_resume must inherit sessionId from implement"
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
      flowRef: "implement-review-gate",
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
    assert.equal(paused.steps.rev_spec?.status, "COMPLETED");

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
