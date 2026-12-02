import assert from "node:assert/strict";
import test from "node:test";
import {
  FlowSchema,
  GateDecisionSchema,
  GraphCursorSchema,
  LensSchema,
  SynthesizeResultSchema,
} from "../src/contracts/index.js";
import { validateFlowGraph } from "../src/dsl/index.js";

test("contracts: validates Lens, SynthesizeResult, GateDecision, GraphCursor, and Graph Flow", () => {
  const lens = LensSchema.parse({
    id: "custom-lens",
    name: "Custom Lens",
    tags: ["review"],
    prompt: "Check invariants.",
  });
  assert.equal(lens.id, "custom-lens");

  const synth = SynthesizeResultSchema.parse({
    verdict: "NEEDS_HUMAN_TRADEOFF",
    summary: "Needs human input",
    actionable: [],
    tradeoffs: [
      {
        id: "T1",
        bucket: "tradeoff",
        severity: "suggestion",
        title: "Cache vs stateless",
        detail: "Choose simplicity or latency",
        sources: ["arch"],
        conflictSummary: "Split opinions",
      },
    ],
    scopeRisks: [],
    noopNotes: ["OK"],
  });
  assert.equal(synth.tradeoffs.length, 1);

  const gate = GateDecisionSchema.parse({
    action: "revise_resume",
    selectedItemIds: ["T1"],
    humanNote: "Keep stateless.",
    saveNoteAsLens: {
      id: "prefer-stateless",
      name: "Prefer Stateless",
      tags: ["architecture"],
    },
  });
  assert.equal(gate.action, "revise_resume");

  const cursor = GraphCursorSchema.parse({
    readyQueue: ["work"],
    edgeFireCounts: {},
    nodeVisitCounts: {},
    totalStepsExecuted: 0,
    executionOrder: [],
  });
  assert.deepEqual(cursor.readyQueue, ["work"]);

  const flow = FlowSchema.parse({
    id: "sample-flow",
    name: "Sample",
    nodes: [
      { id: "work", kind: "agent", prompt: "Do work", lenses: ["custom-lens"] },
      { id: "g", kind: "gate" },
    ],
    edges: [
      { id: "work->g", from: "work", to: "g" },
      { id: "g->work", from: "g", to: "work", when: "steps.g.action != 'approve'", max: 2 },
    ],
  });
  const check = validateFlowGraph(flow, [lens]);
  assert.equal(check.ok, true);
});

test("contracts: validateFlowGraph catches invalid expressions, missing edges, and unknown lenses", () => {
  const flow = FlowSchema.parse({
    id: "bad-flow",
    name: "Bad",
    lenses: ["missing-lens"],
    nodes: [{ id: "s1", kind: "agent", prompt: "x" }],
    edges: [{ id: "s1->ghost", from: "s1", to: "ghost", when: "badExpr(((" }],
  });
  const check = validateFlowGraph(flow, []);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.ok(check.errors.some((e) => e.includes("missing-lens")));
    assert.ok(check.errors.some((e) => e.includes("ghost")));
    assert.ok(check.errors.some((e) => e.includes("invalid 'when'")));
  }
});
