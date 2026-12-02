import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateCondition,
  evaluateExpression,
  validateExpression,
} from "../src/expr.js";
import { assemblePrompt } from "../src/template.js";

test("expr: evaluates comparisons, logical ops, membership, and helpers", () => {
  const ctx = {
    loop: { iteration: 2, prev: { gate: { action: "revise_resume" } } },
    steps: {
      human_gate: { action: "approve" },
      synth: { data: { verdict: "MINOR_FIX", actionable: [{ id: "F1" }, { id: "F2" }] } },
    },
    input: { targets: ["core", "cli"], task: "Verify Engine" },
  };

  assert.equal(evaluateCondition("steps.human_gate.action == 'approve'", ctx), true);
  assert.equal(evaluateCondition("loop.iteration > 1 && steps.synth.data.verdict != 'PASS'", ctx), true);
  assert.equal(evaluateCondition("'core' in input.targets", ctx), true);
  assert.equal(evaluateCondition("input.targets contains 'cli'", ctx), true);
  assert.equal(evaluateExpression("len(steps.synth.data.actionable)", ctx), 2);
  assert.equal(evaluateExpression("lower(input.task)", ctx), "verify engine");
  assert.equal(evaluateExpression("-1", ctx), -1);
  assert.equal(evaluateCondition("exists(steps.human_gate.action) && !false", ctx), true);
});

test("expr: blocks prototype chain pollution and rejects malformed expressions", () => {
  assert.equal(evaluateExpression("input.__proto__", { input: {} }), undefined);
  assert.equal(evaluateExpression("input.constructor", { input: {} }), undefined);
  assert.equal(evaluateExpression("input.prototype", { input: {} }), undefined);

  const bad = validateExpression("steps.a == 'unclosed");
  assert.equal(bad.ok, false);
});

test("template: assembles prompt with lenses, inject, humanNote, readonly, noop, and schema", () => {
  const out = assemblePrompt({
    basePrompt: "Fix {{input.module}}.",
    ctx: { input: { module: "runner" } },
    lenses: [
      {
        id: "tradeoff-over-patching",
        name: "Tradeoff",
        tags: ["review"],
        description: "",
        prompt: "Prefer explicit tradeoffs.",
      },
    ],
    readonly: true,
    allowNoop: true,
    inject: "Focus on {{input.module}}.",
    humanNote: "Keep API minimal.",
    selectedFindingsText: "- [F1] Fix boundary check",
    outputSchema: "SynthesizeResult",
  });

  assert.match(out, /Fix runner\./);
  assert.match(out, /Lens: Tradeoff \(tradeoff-over-patching\)/);
  assert.match(out, /Keep API minimal\./);
  assert.match(out, /READONLY MODE/);
  assert.match(out, /NO_OP ALLOWED/);
  assert.match(out, /SynthesizeResult/);
});
