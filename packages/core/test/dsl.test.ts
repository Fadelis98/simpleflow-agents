import assert from "node:assert/strict";
import test from "node:test";
import {
  autoGroupFlow,
  FlowScriptSyntaxError,
  formatFlowScript,
  hasAutoGroupCandidates,
  parseFlowScript,
  tokenizeFlowScript,
  ungroupFlow,
  validateFlowGraph,
} from "../src/dsl/index.js";

test("dsl: tokenizes, parses, and losslessly round-trips complex cyclic .sf flow", () => {
  const source = `flow demo-cycle "Demo Cycle"
desc "Test lossless round-trip"
coding_provider mock
max_steps 30
concurrency 2
lenses [global-lens]

lens global-lens "Global Lens" tags=[architecture, review] desc="Boundary check" """
Line 1
Line 2 with "quotes"
"""

node start agent name="Start" mode=fresh at=100,40 """
Implement:
{{input.task}}
"""
node r1 agent readonly at=20,180 "Review arch"
node r2 agent mode=resume from=start readonly at=220,180 "Check edge cases"
node synth synthesize from=[r1, r2] at=120,320
node g gate review=synth actions=[approve, revise_resume, abort] at=120,460 "Decide"

start -> [r1, r2]
[r1, r2] -> synth -> g
g -> start when="steps.g.action == 'revise_resume'" max=3 label="Retry"
`;

  const tokens = tokenizeFlowScript(source);
  assert.ok(tokens.length > 10);

  const parsed = parseFlowScript(source);
  assert.equal(parsed.id, "demo-cycle");
  assert.equal(parsed.inlineLenses.length, 1);
  assert.equal(parsed.nodes.length, 5);
  assert.equal(parsed.edges.length, 6);
  assert.deepEqual(parsed.nodes[0]?.pos, { x: 100, y: 40 });
  assert.equal(parsed.nodes[2]?.session_mode, "resume");
  assert.equal(parsed.nodes[2]?.access, "readonly");

  const formatted = formatFlowScript(parsed);
  const reparsed = parseFlowScript(formatted);

  const stripRaw = (f: typeof parsed) => {
    const { rawScript: _ignored, ...rest } = f;
    return rest;
  };
  assert.deepEqual(stripRaw(reparsed), stripRaw(parsed));

  const validation = validateFlowGraph(reparsed, []);
  assert.equal(validation.ok, true);
});

test("dsl: reports exact line and column on syntax errors", () => {
  const bad = `flow bad-syntax "Bad"\n\nnode n1 unknown_kind "oops"\n`;
  assert.throws(
    () => parseFlowScript(bad),
    (err: unknown) =>
      err instanceof FlowScriptSyntaxError &&
      err.line === 3 &&
      err.col > 1 &&
      /Invalid node kind 'unknown_kind'\. Expected agent\|synthesize\|gate\|check\./.test(err.message)
  );

  const removedProbe = `flow no-probe "No Probe"\nnode foo probe readonly "Removed kind"\n`;
  assert.throws(
    () => parseFlowScript(removedProbe),
    (err: unknown) =>
      err instanceof FlowScriptSyntaxError &&
      err.line === 2 &&
      /Invalid node kind 'probe'\. Expected agent\|synthesize\|gate\|check\./.test(err.message)
  );

  const unterminated = `flow bad-str\nnode a agent "unclosed\n`;
  assert.throws(
    () => parseFlowScript(unterminated),
    (err: unknown) => err instanceof FlowScriptSyntaxError && err.line === 2
  );
});

test("dsl: validates missing prompt, unknown refs, and multi-hop chain edge attrs", () => {
  const chain = parseFlowScript(`flow chain-test
node a agent "step a"
node b agent "step b"
node c agent "step c"
a -> b -> c when="steps.b.status == 'COMPLETED'" max=2
`);
  assert.equal(chain.edges.length, 2);
  assert.equal(chain.edges[0]?.when, undefined);
  assert.equal(chain.edges[1]?.when, "steps.b.status == 'COMPLETED'");
  assert.equal(chain.edges[1]?.max, 2);

  const missingPrompt = parseFlowScript(`flow no-prompt
node a agent
`);
  const validation = validateFlowGraph(missingPrompt, []);
  assert.equal(validation.ok, false);
  if (!validation.ok) {
    assert.ok(validation.errors.some((e) => e.includes("non-empty prompt")));
  }
});

test("dsl: parses group blocks, folds/expands deterministically, and preserves execution equivalence", () => {
  const groupedSource = `flow review-grouped "Grouped Review"

node implement agent name="Initial Implement" """
Implement the task:
{{input.task}}
"""
group review_panel "3-Lens Review" {
  node rev_arch agent name="Architecture Review" readonly "Review arch"
  node rev_health agent name="Health Review" readonly "Review health"
  node rev_spec agent name="Spec Review" readonly "Review spec"
}
node synth synthesize name="Synthesize" from=review_panel
node human_gate gate name="Human Gate" review=synth "Decide"

implement -> review_panel
review_panel -> synth
synth -> human_gate
human_gate -> review_panel when="steps.human_gate.action == 're_review'" max=3 label="Re-review"
human_gate ~> [review_panel, synth] label="Prior Gate"
implement ~> rev_arch label="Extra Arch Context"
`;

  const parsed = parseFlowScript(groupedSource);
  assert.equal(parsed.groups.length, 1);
  assert.deepEqual(parsed.groups[0], {
    id: "review_panel",
    name: "3-Lens Review",
    nodeIds: ["rev_arch", "rev_health", "rev_spec"],
  });
  assert.equal(parsed.nodes.length, 6);
  // 3 (implement->panel) + 3 (panel->synth) + 1 (synth->gate) + 3 (gate->panel) + 4 (gate~>panel+synth) + 1 (implement~>rev_arch) = 15
  assert.equal(parsed.edges.length, 15);
  const synthNode = parsed.nodes.find((n) => n.id === "synth");
  assert.deepEqual(synthNode?.from, ["rev_arch", "rev_health", "rev_spec"]);

  // Round-trip preserves groups, folded edges, member-specific edge, and multi-line prompts
  const formatted = formatFlowScript(parsed);
  assert.ok(formatted.includes('group review_panel "3-Lens Review" {'));
  assert.ok(formatted.includes("implement -> review_panel"));
  assert.ok(formatted.includes("review_panel -> synth"));
  assert.ok(formatted.includes("from=review_panel"));
  assert.ok(formatted.includes('implement ~> rev_arch label="Extra Arch Context"'));

  const reparsed = parseFlowScript(formatted);
  const stripRaw = (f: typeof parsed) => {
    const { rawScript: _ignored, ...rest } = f;
    return rest;
  };
  assert.deepEqual(stripRaw(reparsed), stripRaw(parsed));

  // Ungrouping preserves exact flat execution graph (nodes + edges) while clearing groups
  const ungroupedScript = formatFlowScript(parsed, { groupMode: "ungroup" });
  assert.ok(!ungroupedScript.includes("group review_panel"));
  const ungroupedFlow = parseFlowScript(ungroupedScript);
  assert.deepEqual(ungroupedFlow.groups, []);
  assert.deepEqual(ungroupedFlow.nodes, parsed.nodes);
  assert.deepEqual(ungroupedFlow.edges, parsed.edges);

  // Auto-grouping recovers the parallel group deterministically and is idempotent
  assert.equal(hasAutoGroupCandidates(ungroupedFlow), true);
  const autoGrouped = autoGroupFlow(ungroupedFlow);
  assert.deepEqual(autoGrouped.groups, [{ id: "group_1", nodeIds: ["rev_arch", "rev_health", "rev_spec"] }]);
  assert.equal(hasAutoGroupCandidates(autoGrouped), false);
  assert.deepEqual(autoGroupFlow(autoGrouped).groups, autoGrouped.groups);

  // formatFlowScript with groupMode="group" produces valid grouped script with identical execution graph
  const autoFormatted = formatFlowScript(ungroupedFlow, { groupMode: "group" });
  assert.ok(autoFormatted.includes("group group_1 {"));
  const autoReparsed = parseFlowScript(autoFormatted);
  assert.deepEqual(autoReparsed.nodes, ungroupedFlow.nodes);
  assert.deepEqual(autoReparsed.edges, ungroupedFlow.edges);
  assert.deepEqual(autoReparsed.groups, autoGrouped.groups);

  // Single-group ungroup works by ID
  assert.deepEqual(ungroupFlow(autoGrouped, "group_1").groups, []);

  // Validation catches group/node id collisions
  const collided = {
    ...parsed,
    groups: [{ id: "implement", nodeIds: ["rev_arch", "rev_health"] }],
  };
  const v = validateFlowGraph(collided, []);
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.ok(v.errors.some((e) => e.includes("collides with a node id")));
  }
});
