import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { parseFlowScript } from "../src/dsl/index.js";
import { createSimpleFlow, flow } from "../src/sdk/index.js";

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
      .agent("review", { mode: "resume", from: "draft", readonly: true, prompt: "Self-challenge draft" })
      .synthesize("synth", { from: ["draft", "review"] })
      .edge("draft", "review")
      .edge("review", "synth");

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
    assert.equal(state.steps.review?.status, "COMPLETED");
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

    const check = await sf.agent({
      id: "check_code",
      mode: "resume",
      from: "write_code",
      readonly: true,
      prompt: "Check abstraction level",
    });
    assert.equal(check.status, "COMPLETED");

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

test("sdk: flow().check() and client.check() build and execute deterministic check nodes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-sdk-check-"));
  try {
    const builder = flow("sdk-check-demo", "SDK Check Demo")
      .check("verify", {
        name: "Verify JSON",
        cmd: [process.execPath, "-e", 'console.log(JSON.stringify({ ready: true }))'],
        outputSchema: "JsonObject",
      })
      .agent("done", { prompt: "Done {{steps.verify.data.ready}}" })
      .edge("verify", "done", { when: "steps.verify.ok == true" });

    const script = builder.toScript();
    assert.match(script, /node verify check /);
    const state = await builder.run({ cwd: dir, input: {} });
    assert.equal(state.status, "COMPLETED");
    assert.equal(state.steps.verify?.ok, true);
    assert.equal(state.steps.verify?.exitCode, 0);
    assert.deepEqual(state.steps.verify?.data, { ready: true });

    const sf = createSimpleFlow({ cwd: dir, flowId: "sdk-client-check" });
    const checkRec = await sf.check({
      id: "unit_check",
      cmd: [process.execPath, "-e", "process.exit(3)"],
    });
    assert.equal(checkRec.status, "COMPLETED");
    assert.equal(checkRec.ok, false);
    assert.equal(checkRec.exitCode, 3);
    const finalState = sf.finish();
    assert.equal(finalState.status, "COMPLETED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
