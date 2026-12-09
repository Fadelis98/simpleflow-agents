import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import {
  buildLiveRunStatus,
  listAggregatedRunsDetailed,
  listWorkspacesDetailed,
  readNormalizedStepStreamTail,
  resolveTargetRunId,
  RunStore,
  type RunState,
} from "../src/index.js";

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

test("live-status: builds compact running snapshot with elapsed/idle/actions, tolerates partial JSONL, and tails normalized stream", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-live-status-"));
  try {
    const store = new RunStore(dir);
    const runId = "run-live-1";
    const t0 = "2026-12-01T10:00:00.000Z";
    const t1 = "2026-12-01T10:00:05.000Z";
    const t2 = "2026-12-01T10:00:12.000Z";
    const t3 = "2026-12-01T10:00:20.000Z";
    const nowMs = Date.parse("2026-12-01T10:00:35.000Z");

    store.createRunDir(runId);
    const state: RunState = {
      runId,
      flowId: "audit-flow",
      flowName: "Audit Flow",
      cwd: dir,
      status: "RUNNING",
      input: {},
      extraLenses: [],
      cursor: {
        readyQueue: [],
        edgeFireCounts: {},
        nodeVisitCounts: { plan: 1, rev: 1 },
        totalStepsExecuted: 1,
        executionOrder: ["plan"],
        pendingGateInjections: {},
      },
      steps: {
        plan: {
          id: "plan",
          type: "agent",
          status: "COMPLETED",
          provider: "claude",
          durationMs: 4200,
          outputText: "Plan done",
          startedAt: t0,
          completedAt: t1,
        },
        rev: {
          id: "rev",
          type: "agent",
          status: "RUNNING",
          provider: "codex",
          iteration: 1,
          startedAt: t1,
        },
      },
      createdAt: t0,
      updatedAt: t1,
    };
    store.writeState(state);

    store.appendEvent(runId, { type: "step.started", ts: t1, runId, stepId: "rev", stepType: "agent", provider: "codex", iteration: 1 });
    store.appendEvent(runId, {
      type: "step.stream",
      ts: t2,
      runId,
      stepId: "rev",
      stream: "stdout",
      chunk: JSON.stringify({
        type: "item.started",
        item: { id: "cmd_1", type: "command_execution", command: "pnpm test" },
      }) + "\n",
    });
    store.appendEvent(runId, {
      type: "step.stream",
      ts: t3,
      runId,
      stepId: "rev",
      stream: "stdout",
      chunk: JSON.stringify({
        type: "item.started",
        item: { id: "cmd_2", type: "command_execution", command: "git diff --stat" },
      }) + "\n",
    });
    // Simulate an active external writer leaving an incomplete trailing JSONL line without newline
    appendFileSync(join(store.runDir(runId), "events.jsonl"), '{"type":"step.stream","truncated":true', "utf8");

    assert.equal(resolveTargetRunId(store), runId);

    const status = buildLiveRunStatus(store, runId, { recentLimit: 5, nowMs });
    assert.equal(status.status, "RUNNING");
    assert.equal(status.elapsedMs, 35_000);
    assert.equal(status.counts.completed, 1);
    assert.equal(status.counts.running, 1);
    assert.equal(status.nextActionHint, "wait");
    assert.equal(status.runningSteps.length, 1);
    assert.equal(status.runningSteps[0]?.id, "rev");
    assert.equal(status.runningSteps[0]?.elapsedMs, 30_000);
    assert.equal(status.runningSteps[0]?.idleMs, 15_000);
    assert.equal(status.runningSteps[0]?.lastAction?.kind, "cmd");
    assert.match(status.runningSteps[0]?.lastAction?.label ?? "", /git diff --stat/);

    const tail = readNormalizedStepStreamTail(store, runId, "rev", 1);
    assert.equal(tail.totalEntries, 2);
    assert.equal(tail.truncated, true);
    assert.equal(tail.entries.length, 1);
    assert.match(tail.entries[0]?.label ?? "", /git diff --stat/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("registry warnings (T2): exposes warnings for malformed workspaces.json and unreadable run state without throwing", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "sf-warn-home-"));
  const repoDir = mkdtempSync(join(tmpdir(), "sf-warn-repo-"));
  try {
    writeFileSync(join(homeDir, "workspaces.json"), "{not-valid-json", "utf8");
    const wsRes = listWorkspacesDetailed({ homeDir });
    assert.deepEqual(wsRes.workspaces, []);
    assert.ok(wsRes.warnings.some((w) => w.includes("Failed to parse workspace registry")));

    const badRunDir = join(repoDir, ".simpleflow", "runs", "run-corrupt-1");
    mkdirSync(badRunDir, { recursive: true });
    writeFileSync(join(badRunDir, "state.json"), "{broken", "utf8");

    const runsRes = listAggregatedRunsDetailed({ homeDir, scope: "all", cwd: repoDir });
    assert.ok(runsRes.warnings.some((w) => w.includes("Failed to parse workspace registry")));
    assert.ok(runsRes.warnings.some((w) => w.includes("Skipped unreadable run state")));
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
