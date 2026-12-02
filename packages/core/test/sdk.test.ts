import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseFlowScript } from "../src/dsl/index.js";
import { createSimpleFlow, flow } from "../src/sdk/index.js";

test("sdk: fluent flow() builder generates valid .sf script and executes graph", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-sdk-builder-"));
  try {
    const builder = flow("sdk-demo", "SDK Demo")
      .desc("Built programmatically in TS")
      .inlineLens({
        id: "sdk-lens",
        name: "SDK Inline Lens",
        tags: ["architecture"],
        description: "Keep interfaces crisp",
        prompt: "Check public API surface.",
      })
      .agent("draft", { prompt: "Draft solution for {{input.task}}", lenses: ["sdk-lens"] })
      .probe("probe", { from: "draft", prompt: "Self-challenge draft" })
      .synthesize("synth", { from: ["draft", "probe"] })
      .edge("draft", "probe")
      .edge("probe", "synth");

    const script = builder.toScript();
    const reparsed = parseFlowScript(script);
    assert.equal(reparsed.nodes.length, 3);
    assert.equal(reparsed.edges.length, 2);

    const state = await builder.run({
      cwd: dir,
      input: { task: "Build programmable SDK" },
    });
    assert.equal(state.status, "COMPLETED");
    assert.equal(state.steps.draft?.status, "COMPLETED");
    assert.equal(state.steps.probe?.noop, true);
    assert.equal(state.steps.synth?.status, "COMPLETED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sdk: createSimpleFlow imperative client executes primitives, persists events, and exports .sf", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-sdk-client-"));
  try {
    const sf = createSimpleFlow({
      cwd: dir,
      flowId: "agent-script",
      input: { task: "Refactor cache" },
      onGate: async () => ({
        action: "approve",
        selectedItemIds: [],
        humanNote: "Looks clean",
      }),
    });

    const impl = await sf.agent({
      id: "write_code",
      prompt: "Implement {{input.task}}",
      lenses: ["abstraction-level-check"],
    });
    assert.equal(impl.status, "COMPLETED");

    const check = await sf.probe({
      id: "check_code",
      from: "write_code",
      prompt: "Check abstraction level",
    });
    assert.equal(check.noop, true);

    const summary = await sf.synthesize({ id: "summary", from: ["write_code", "check_code"] });
    assert.equal(summary.status, "COMPLETED");

    const gateRes = await sf.gate({ id: "confirm", reviewFrom: "summary" });
    assert.equal(gateRes.status, "RESOLVED");
    assert.equal(gateRes.decision.action, "approve");

    const finalState = sf.finish();
    assert.equal(finalState.status, "COMPLETED");

    const exportedScript = sf.toFlowScript();
    const parsed = parseFlowScript(exportedScript);
    assert.equal(parsed.nodes.length, 4);
    assert.equal(parsed.edges.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
