import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SimpleFlowRunner } from "../src/engine/index.js";
import { CodexCliDriver, spawnStreamingCli } from "../src/providers/index.js";

const FANOUT_FLOW = `
flow retry-fanout "Retry Fanout Test"
coding_provider mock
decision_provider mock
concurrency 1

node build agent "Build feature {{input.task}}"
node rev_ok agent readonly "Review A"
node rev_fail agent readonly "Review B"
node synth synthesize from=[rev_ok, rev_fail] "Synthesize reviews"
node human_gate gate review=synth actions=[approve, abort] "Decide"

build -> [rev_ok, rev_fail]
[rev_ok, rev_fail] -> synth -> human_gate
`;

function createFakeCli(dir: string, name: string, scriptBody: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("retry: default resume reuses completed siblings, resumes failed node session, and reaches gate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-retry-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const failed = await runner.startRun({
      script: FANOUT_FLOW,
      cwd: dir,
      input: { task: "X" },
      mockScript: {
        rev_fail: { error: "simulated timeout" },
      },
    });

    assert.equal(failed.status, "FAILED");
    assert.equal(failed.steps.build?.status, "COMPLETED");
    assert.equal(failed.steps.rev_ok?.status, "COMPLETED");
    assert.equal(failed.steps.rev_fail?.status, "FAILED");
    const capturedSessionId = failed.steps.rev_fail?.sessionId;
    assert.ok(capturedSessionId, "Failed step should persist captured sessionId");

    const plan = runner.planRetry(failed.runId);
    assert.equal(plan.requestedMode, "resume");
    assert.deepEqual(plan.reusedNodeIds, ["rev_ok"]);
    assert.equal(plan.retryNodes.length, 1);
    assert.equal(plan.retryNodes[0]?.node.id, "rev_fail");
    assert.equal(plan.retryNodes[0]?.effectiveMode, "resume");
    assert.equal(plan.retryNodes[0]?.sessionId, capturedSessionId);

    const revOkStartedBefore = failed.steps.rev_ok?.startedAt;
    const retried = await runner.retryRun(failed.runId, {
      mockScript: {},
    });

    assert.equal(retried.status, "WAITING_HUMAN");
    assert.equal(retried.pendingGate?.stepId, "human_gate");
    assert.equal(retried.steps.rev_ok?.startedAt, revOkStartedBefore, "Completed sibling must not be re-executed");
    assert.equal(retried.steps.rev_fail?.status, "COMPLETED");
    assert.equal(retried.steps.rev_fail?.sessionMode, "resume");
    assert.equal(retried.steps.rev_fail?.sessionId, capturedSessionId);
    assert.equal(retried.steps.synth?.status, "COMPLETED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("retry: recovers thread_id from events.jsonl when state.steps lacks failed step record", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-retry-ev-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const failed = await runner.startRun({
      script: FANOUT_FLOW,
      cwd: dir,
      input: { task: "Y" },
      mockScript: {
        rev_fail: { error: "simulated timeout" },
      },
    });

    const store = runner.getRunStore();
    const state = store.loadState(failed.runId);
    delete state.steps.rev_fail;
    store.writeState(state);
    store.appendEvent(failed.runId, {
      type: "step.stream",
      ts: new Date().toISOString(),
      runId: failed.runId,
      stepId: "rev_fail",
      stream: "stdout",
      chunk: JSON.stringify({ type: "thread.started", thread_id: "thread-from-events-123" }) + "\n",
    });

    const plan = runner.planRetry(failed.runId);
    assert.equal(plan.retryNodes[0]?.effectiveMode, "resume");
    assert.equal(plan.retryNodes[0]?.sessionId, "thread-from-events-123");

    const freshPlan = runner.planRetry(failed.runId, { mode: "fresh" });
    assert.equal(freshPlan.retryNodes[0]?.effectiveMode, "fresh");
    assert.equal(freshPlan.retryNodes[0]?.sessionId, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("codex driver: places extraArgs before resume subcommand and streams sessionId live", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-codex-args-"));
  try {
    const fakeBin = createFakeCli(
      dir,
      "fake-codex",
      `
      const argv = process.argv.slice(2);
      console.log(JSON.stringify({ type: "thread.started", thread_id: "thr-live-42" }));
      console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(argv) } }));
      `
    );
    const driver = new CodexCliDriver("codex-ro", {
      bin: fakeBin,
      extraArgs: ["-s", "read-only"],
    });

    let liveSessionId: string | undefined;
    const res = await driver.invoke({
      providerId: "codex-ro",
      cwd: dir,
      stepId: "rev_arch",
      stepType: "agent",
      prompt: "Continue review",
      sessionMode: "resume",
      sessionId: "thr-prev-99",
      onSessionId: (sid) => {
        liveSessionId = sid;
      },
    });

    assert.equal(liveSessionId, "thr-live-42");
    const passedArgs = JSON.parse(res.text) as string[];
    const sandboxIdx = passedArgs.indexOf("-s");
    const resumeIdx = passedArgs.indexOf("resume");
    assert.ok(sandboxIdx > 0 && resumeIdx > sandboxIdx, `Expected -s before resume, got ${JSON.stringify(passedArgs)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("spawnStreamingCli: idleTimeoutMs kills silent process while letting active streams finish", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-idle-"));
  try {
    const silentBin = createFakeCli(dir, "silent", `setTimeout(() => console.log("late"), 2000);`);
    await assert.rejects(
      () =>
        spawnStreamingCli({
          bin: silentBin,
          args: [],
          cwd: dir,
          timeoutMs: 5000,
          idleTimeoutMs: 120,
        }),
      /idle-timed out after 120ms/
    );

    const activeBin = createFakeCli(
      dir,
      "active",
      `
      let count = 0;
      const t = setInterval(() => {
        count += 1;
        console.log("tick " + count);
        if (count >= 4) { clearInterval(t); process.exit(0); }
      }, 60);
      `
    );
    const okRes = await spawnStreamingCli({
      bin: activeBin,
      args: [],
      cwd: dir,
      timeoutMs: 5000,
      idleTimeoutMs: 180,
    });
    assert.equal(okRes.exitCode, 0);
    assert.match(okRes.stdout, /tick 4/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
