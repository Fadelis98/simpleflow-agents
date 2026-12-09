import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import {
  bundleFlowWithLenses,
  deleteUserFlow,
  deleteUserLens,
  loadFlows,
  loadLenses,
  RunStore,
  saveUserFlow,
  saveUserLens,
} from "../src/store/index.js";
import { parseFlowScript } from "../src/dsl/index.js";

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

test("run-store: persists flow snapshots, events, atomic state, step artifacts, and forks", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-store-"));
  try {
    const store = new RunStore(dir);
    store.writeFlowSnapshot("r1", 'flow f1 "F1"\n\nnode s1 agent "ok"\n');
    store.writeState({
      runId: "r1",
      flowId: "f1",
      flowName: "F1",
      cwd: dir,
      status: "COMPLETED",
      input: { task: "demo" },
      extraLenses: [],
      cursor: {
        readyQueue: [],
        edgeFireCounts: { "s1->s2": 1 },
        nodeVisitCounts: { s1: 1, s2: 1 },
        totalStepsExecuted: 2,
        executionOrder: ["s1", "s2"],
        pendingGateInjections: {},
      },
      steps: {
        s1: { id: "s1", type: "agent", status: "COMPLETED", startedAt: "2026-12-01T00:00:00.000Z" },
        s2: { id: "s2", type: "gate", status: "COMPLETED", startedAt: "2026-12-01T00:00:01.000Z" },
      },
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:02.000Z",
    });
    store.appendEvent("r1", {
      type: "run.started",
      ts: "2026-12-01T00:00:00.000Z",
      runId: "r1",
      flowId: "f1",
      cwd: dir,
    });
    store.writeStepArtifact("r1", "s1", "hello artifact", { ok: true });

    const loaded = store.loadState("r1");
    assert.equal(loaded.steps.s1?.status, "COMPLETED");
    assert.equal(store.loadEvents("r1").length, 1);
    assert.match(store.loadFlowSnapshot("r1") ?? "", /flow f1/);

    const forked = store.forkRun(
      "r1",
      "s1",
      "r2",
      {
        readyQueue: ["s2"],
        edgeFireCounts: {},
        nodeVisitCounts: { s1: 1 },
        totalStepsExecuted: 1,
        executionOrder: ["s1"],
        pendingGateInjections: {},
      },
      new Set(["s1"])
    );
    assert.equal(forked.forkedFrom?.runId, "r1");
    assert.ok(forked.steps.s1);
    assert.equal(forked.steps.s2, undefined);
    assert.match(store.loadFlowSnapshot("r2") ?? "", /flow f1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("asset-loader: saves/deletes user lenses & flows and bundles portable lenses", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-assets-"));
  try {
    const savedLens = saveUserLens(dir, {
      id: "user-test-lens",
      name: "User Test Lens",
      tags: ["custom"],
      description: "Test",
      prompt: "Always verify boundaries.",
    });
    assert.equal(savedLens.source, "project");
    assert.ok(loadLenses({ cwd: dir }).some((l) => l.id === "user-test-lens"));

    const savedFlow = saveUserFlow(
      dir,
      {
        script:
          'flow user-demo "User Demo"\n\nnode a agent lenses=[user-test-lens] "Do task"\nnode b gate "Check"\n\na -> b\n',
      },
      loadLenses({ cwd: dir })
    );
    assert.equal(savedFlow.source, "project");
    assert.ok(loadFlows({ cwd: dir }).some((f) => f.id === "user-demo"));

    const bundled = bundleFlowWithLenses(savedFlow, loadLenses({ cwd: dir }));
    const parsedBundled = parseFlowScript(bundled);
    assert.equal(parsedBundled.inlineLenses.length, 1);
    assert.equal(parsedBundled.inlineLenses[0]?.id, "user-test-lens");

    assert.equal(deleteUserFlow(dir, "user-demo"), true);
    assert.equal(loadFlows({ cwd: dir }).some((f) => f.id === "user-demo"), false);

    assert.equal(deleteUserLens(dir, "user-test-lens"), true);
    assert.equal(loadLenses({ cwd: dir }).some((l) => l.id === "user-test-lens"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
