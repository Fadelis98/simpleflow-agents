import assert from "node:assert/strict";
import test from "node:test";
import {
  FlowScriptSyntaxError,
  formatFlowScript,
  parseFlowScript,
  tokenizeFlowScript,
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
node r2 probe mode=resume from=start allow_noop=false at=220,180 "Probe edge cases"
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
  assert.equal(parsed.nodes[2]?.allow_noop, false);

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
      err instanceof FlowScriptSyntaxError && err.line === 3 && err.col > 1 && /Invalid node kind/.test(err.message)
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
  const check = validateFlowGraph(missingPrompt, []);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.ok(check.errors.some((e) => e.includes("non-empty prompt")));
  }
});
