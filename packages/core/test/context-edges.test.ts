import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { formatFlowScript, parseFlowScript, validateFlowGraph } from "../src/dsl/index.js";
import { computeEntryNodes, SimpleFlowRunner } from "../src/engine/index.js";
import { ProviderRegistry, type DriverInvokeRequest, type ProviderDriver } from "../src/providers/index.js";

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

test("context-edges: parses, round-trips, validates constraints, and emits AST disconnect warnings", () => {
  const script = `flow ctx-plan "Plan -> Gate -> Build"
coding_provider mock

node plan agent readonly "Propose Option A vs B"
node decide gate actions=[option_a, abort] "Choose"
node build_a agent mode=fresh "Implement Option A"

plan -> decide
decide -> build_a when="steps.decide.action == 'option_a'" label="Option A"
plan ~> build_a label="Approved Plan"
`;
  const parsed = parseFlowScript(script);
  assert.equal(parsed.edges.length, 3);
  const ctxEdge = parsed.edges.find((e) => e.kind === "context");
  assert.ok(ctxEdge);
  assert.equal(ctxEdge.id, "plan~>build_a");
  assert.deepEqual(computeEntryNodes(parsed), ["plan"]);

  const formatted = formatFlowScript(parsed);
  assert.match(formatted, /plan ~> build_a label="Approved Plan"/);
  const reparsed = parseFlowScript(formatted);
  assert.equal(reparsed.edges.filter((e) => e.kind === "context").length, 1);

  const valid = validateFlowGraph(parsed, []);
  assert.equal(valid.ok, true);
  assert.equal(valid.warnings.length, 0);

  // Without ~> or {{steps.plan...}}, silent disconnect warning fires
  const disconnected = parseFlowScript(`flow disconnected-plan
node plan agent readonly "Propose Option A vs B"
node decide gate actions=[option_a, abort] "Choose"
node build_a agent mode=fresh "Implement Option A without referencing plan"
plan -> decide
decide -> build_a when="steps.decide.action == 'option_a'"
`);
  const warnCheck = validateFlowGraph(disconnected, []);
  assert.equal(warnCheck.ok, true);
  assert.equal(warnCheck.warnings.length, 1);
  assert.equal(warnCheck.warnings[0]?.code, "SILENT_CONTEXT_DISCONNECT");
  assert.equal(warnCheck.warnings[0]?.from, "plan");
  assert.equal(warnCheck.warnings[0]?.to, "build_a");

  // With {{steps.plan.outputText}}, warning clears
  const interpolated = parseFlowScript(`flow interp-plan
node plan agent readonly "Propose"
node build_a agent mode=fresh "Implement: {{steps.plan.outputText}}"
plan -> build_a
`);
  assert.equal(validateFlowGraph(interpolated, []).warnings.length, 0);

  // Context edge to gate is rejected (T2)
  const badToGate = parseFlowScript(`flow bad-ctx-gate
node a agent readonly "Plan"
node g gate "Decide"
a -> g
a ~> g
`);
  const badCheck = validateFlowGraph(badToGate, []);
  assert.equal(badCheck.ok, false);
  if (!badCheck.ok) {
    assert.ok(badCheck.errors.some((e) => /cannot target gate node/i.test(e)));
  }

  // Context edge with when/max throws syntax error
  assert.throws(
    () =>
      parseFlowScript(`flow bad-ctx-when
node a agent "A"
node b agent "B"
a ~> b when="true"
`),
    /cannot specify 'when' or 'max'/i
  );
});

test("context-edges: injects upstream output & cumulative multi-round gate history without scheduling context edges, and truncates on fork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-ctx-run-"));
  const promptsByStep = new Map<string, string[]>();

  const captureDriver: ProviderDriver = {
    id: "capture",
    kind: "mock",
    capabilities: {
      tier: "cli",
      supportsResume: true,
      supportsFork: true,
      supportsStreaming: true,
      supportedAccess: ["none", "readonly", "write"],
    },
    async invoke(req: DriverInvokeRequest) {
      const list = promptsByStep.get(req.stepId) ?? [];
      list.push(req.prompt);
      promptsByStep.set(req.stepId, list);

      if (req.stepType === "synthesize") {
        const iter = req.iteration ?? 1;
        const synth = {
          verdict: "NEEDS_HUMAN_TRADEOFF",
          summary: `Round ${iter} synth`,
          actionable: [
            { id: `F${iter}`, bucket: "actionable", severity: "suggestion", title: `Fix R${iter}`, detail: "d", sources: ["rev"] },
          ],
          tradeoffs: [
            { id: `T${iter}`, bucket: "tradeoff", severity: "suggestion", title: `Deferred Tradeoff R${iter}`, detail: "t", sources: ["rev"] },
          ],
          scopeRisks: [],
          noopNotes: [],
        };
        return { providerId: req.providerId, text: JSON.stringify(synth), data: synth, durationMs: 1 };
      }

      return {
        providerId: req.providerId,
        text: `OUTPUT_${req.stepId}_ITER_${req.iteration ?? 1}`,
        sessionId: `sess-${req.stepId}`,
        durationMs: 1,
      };
    },
  };

  try {
    const registry = new ProviderRegistry();
    registry.register(captureDriver);
    const runner = new SimpleFlowRunner(dir, { registry });

    const script = `flow ctx-loop "Context Loop"
coding_provider capture
decision_provider capture

node plan agent readonly "Make plan"
node build agent mode=fresh "Build from plan"
node rev agent readonly "Review build"
node synth synthesize from=[rev] "Synthesize"
node g gate review=synth actions=[approve, revise, abort] "Decide"
node revise agent mode=resume from=[revise, build] "Apply fix"

plan -> build -> rev -> synth -> g
g -> revise when="steps.g.action == 'revise'" max=3
revise -> rev

plan ~> build
g ~> [rev, synth]
`;

    // Round 1
    const r1 = await runner.startRun({ script, cwd: dir });
    assert.equal(r1.status, "WAITING_HUMAN");
    // Context edge must not enter edgeFireCounts
    assert.equal(r1.cursor.edgeFireCounts["plan~>build"], undefined);
    assert.equal(r1.cursor.edgeFireCounts["g~>rev"], undefined);
    assert.equal(r1.cursor.edgeFireCounts["g~>synth"], undefined);
    // build received plan's output via plan ~> build
    assert.match(promptsByStep.get("build")?.[0] ?? "", /OUTPUT_plan_ITER_1/);
    // Round 1 rev/synth did NOT see any unexecuted gate context
    assert.doesNotMatch(promptsByStep.get("rev")?.[0] ?? "", /Context from Gate/);

    // Invalid selectedItemIds must be rejected (F2)
    await assert.rejects(
      () => runner.resumeRun(r1.runId, { action: "revise", selectedItemIds: ["UNKNOWN_ID"], extraLenses: [] }),
      /unknown ID\(s\): \[UNKNOWN_ID\]/i
    );

    // Resolve Round 1: adopt F1, defer T1
    const r2 = await runner.resumeRun(r1.runId, {
      action: "revise",
      selectedItemIds: ["F1"],
      humanNote: "Skip T1 permanently",
      extraLenses: [],
    });
    assert.equal(r2.status, "WAITING_HUMAN");
    assert.equal(r2.gateHistory?.length, 1);
    // Round 2 rev and synth saw Round 1's adopted F1 AND deferred T1 + humanNote!
    const revR2 = promptsByStep.get("rev")?.[1] ?? "";
    const synthR2 = promptsByStep.get("synth")?.[1] ?? "";
    assert.match(revR2, /Deferred Tradeoff R1/);
    assert.match(revR2, /Skip T1 permanently/);
    assert.match(synthR2, /Deferred Tradeoff R1/);

    // Resolve Round 2: adopt F2, defer T2 -> Round 3 should see BOTH Round 1 & Round 2!
    const r3 = await runner.resumeRun(r1.runId, {
      action: "revise",
      selectedItemIds: ["F2"],
      humanNote: "Also defer T2",
      extraLenses: [],
    });
    assert.equal(r3.status, "WAITING_HUMAN");
    assert.equal(r3.gateHistory?.length, 2);
    const revR3 = promptsByStep.get("rev")?.[2] ?? "";
    assert.match(revR3, /Round 1 \(action=revise\)/);
    assert.match(revR3, /Round 2 \(action=revise\)/);
    assert.match(revR3, /Deferred Tradeoff R1/);
    assert.match(revR3, /Deferred Tradeoff R2/);

    // Fork from 'build' (before any gate occurred) must truncate gateHistory cleanly!
    const forked = await runner.forkAndRun(r1.runId, "build");
    assert.equal(forked.status, "WAITING_HUMAN");
    assert.equal(forked.gateHistory, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forkAndRun: preserves exhausted max-bounded edgeFireCounts prior to fork target", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-fork-max-edge-"));
  try {
    const script = `flow fork-max-edge "Fork Max Edge"
coding_provider mock
decision_provider mock

node a agent "Step A"
node b agent "Step B"
node c agent "Step C"

a -> b
b -> a max=1
b -> c
`;
    const runner = new SimpleFlowRunner(dir);
    const original = await runner.startRun({ script, cwd: dir });
    assert.equal(original.status, "COMPLETED");
    assert.deepEqual(original.cursor.executionOrder, ["a", "b", "a", "b", "c"]);

    // Fork from the second 'b': b -> a [max=1] already fired once before this fork point, so it must NOT fire again.
    const forked = await runner.forkAndRun(original.runId, "b");
    assert.equal(forked.status, "COMPLETED");
    assert.deepEqual(forked.cursor.executionOrder, ["a", "b", "a", "b", "c"]);
    assert.equal(forked.cursor.nodeVisitCounts.a, 2);
    assert.equal(forked.cursor.nodeVisitCounts.b, 2);
    assert.equal(forked.cursor.nodeVisitCounts.c, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
