import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  resolveEffectiveAccess,
  validateNodeAccessConflict,
} from "../src/contracts/index.js";
import { formatFlowScript, parseFlowScript, validateFlowGraph } from "../src/dsl/index.js";
import { partitionRunnableBatch, SimpleFlowRunner } from "../src/engine/index.js";
import { ClaudeCliDriver, CodexCliDriver, ProviderRegistry } from "../src/providers/index.js";

function createEchoArgvBin(dir: string, name: string, outputMode: "claude" | "codex"): string {
  const file = join(dir, `${name}.mjs`);
  const body =
    outputMode === "claude"
      ? `const argv = process.argv.slice(2); console.log(JSON.stringify({ type: "result", session_id: "s-1", result: JSON.stringify(argv) }));`
      : `const argv = process.argv.slice(2); console.log(JSON.stringify({ type: "thread.started", thread_id: "t-1" })); console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(argv) } }));`;
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("access: resolves kind defaults, legacy readonly aliases, overrides, and rejects conflicts", () => {
  assert.equal(resolveEffectiveAccess({ id: "a", kind: "agent" }), "write");
  assert.equal(resolveEffectiveAccess({ id: "a", kind: "agent", readonly: true }), "readonly");
  assert.equal(resolveEffectiveAccess({ id: "p", kind: "probe" }), "readonly");
  assert.equal(resolveEffectiveAccess({ id: "p", kind: "probe", readonly: false }), "write");
  assert.equal(resolveEffectiveAccess({ id: "s", kind: "synthesize" }), "none");
  assert.equal(resolveEffectiveAccess({ id: "s", kind: "synthesize", access: "readonly" }), "readonly");
  assert.equal(resolveEffectiveAccess({ id: "s", kind: "synthesize" }, { access: "readonly" }), "readonly");

  assert.ok(validateNodeAccessConflict({ id: "bad", kind: "agent", access: "write", readonly: true }));
  assert.ok(validateNodeAccessConflict({ id: "bad2", kind: "synthesize", access: "none", readonly: false }));
  assert.ok(validateNodeAccessConflict({ id: "g", kind: "gate", access: "readonly" }));

  const parsed = parseFlowScript(`flow acc-rt "Access Roundtrip"
node a agent access=none "Pure text agent"
node b agent readonly "Readonly agent"
node s synthesize access=readonly from=[a, b] "Fact-checking synth"
a -> s
b -> s
`);
  assert.equal(parsed.nodes[0]?.access, "none");
  assert.equal(parsed.nodes[1]?.access, "readonly");
  assert.equal(parsed.nodes[2]?.access, "readonly");
  const formatted = formatFlowScript(parsed);
  assert.match(formatted, /node a agent access=none/);
  assert.match(formatted, /node b agent readonly/);
  assert.match(formatted, /node s synthesize access=readonly/);

  const conflicting = parseFlowScript(`flow bad-acc
node a agent access=write readonly "Conflict"
`);
  const check = validateFlowGraph(conflicting, []);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.ok(check.errors.some((e) => /conflicting access='write' and readonly=true/i.test(e)));
  }
});

test("access: ClaudeCliDriver enforces --tools/--strict-mcp-config, applies writeArgs only on write, and rejects conflicting extraArgs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-acc-claude-"));
  try {
    const bin = createEchoArgvBin(dir, "fake-claude", "claude");
    const driver = new ClaudeCliDriver("claude", {
      bin,
      writeArgs: ["--permission-mode", "bypassPermissions"],
    });

    const noneRes = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "synth",
      stepType: "synthesize",
      prompt: "Merge",
      sessionMode: "fresh",
      access: "none",
    });
    const noneArgs = JSON.parse(noneRes.text) as string[];
    assert.ok(noneArgs.includes("--tools") && noneArgs[noneArgs.indexOf("--tools") + 1] === "");
    assert.ok(noneArgs.includes("--strict-mcp-config"));
    assert.ok(!noneArgs.includes("bypassPermissions"), "writeArgs must not leak into access=none");

    const roRes = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "rev",
      stepType: "agent",
      prompt: "Inspect",
      sessionMode: "fresh",
      access: "readonly",
    });
    const roArgs = JSON.parse(roRes.text) as string[];
    assert.equal(roArgs[roArgs.indexOf("--tools") + 1], "Read,Glob,Grep");
    assert.ok(roArgs.includes("--strict-mcp-config"));
    assert.ok(!roArgs.includes("bypassPermissions"));

    const writeRes = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "impl",
      stepType: "agent",
      prompt: "Edit",
      sessionMode: "fresh",
      access: "write",
    });
    const writeArgs = JSON.parse(writeRes.text) as string[];
    assert.ok(writeArgs.includes("bypassPermissions"), "writeArgs must apply on access=write");

    const unsafeDriver = new ClaudeCliDriver("claude-unsafe", {
      bin,
      extraArgs: ["--permission-mode", "bypassPermissions"],
    });
    assert.throws(() => unsafeDriver.validateAccess("readonly"), /conflicting with access='readonly'/i);
    assert.throws(() => unsafeDriver.validateAccess("none"), /conflicting with access='none'/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("access: CodexCliDriver places sandbox before resume, rejects access=none & extraArgs conflicts, and runner preflight catches them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-acc-codex-"));
  try {
    const bin = createEchoArgvBin(dir, "fake-codex", "codex");
    const driver = new CodexCliDriver("codex", { bin });

    const roRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "rev",
      stepType: "agent",
      prompt: "Audit",
      sessionMode: "resume",
      sessionId: "thr-99",
      access: "readonly",
    });
    const roArgs = JSON.parse(roRes.text) as string[];
    const sIdx = roArgs.indexOf("-s");
    const rIdx = roArgs.indexOf("resume");
    assert.equal(roArgs[sIdx + 1], "read-only");
    assert.ok(sIdx > 0 && rIdx > sIdx);

    const wRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "impl",
      stepType: "agent",
      prompt: "Build",
      sessionMode: "fresh",
      access: "write",
    });
    const wArgs = JSON.parse(wRes.text) as string[];
    assert.equal(wArgs[wArgs.indexOf("-s") + 1], "workspace-write");

    assert.throws(() => driver.validateAccess("none"), /does not support access='none'/i);

    const dupSandboxDriver = new CodexCliDriver("codex-dup", {
      bin: process.execPath,
      extraArgs: ["-s", "read-only", "-s", "workspace-write"],
    });
    assert.throws(
      () => dupSandboxDriver.validateAccess("readonly"),
      /conflicting with access='readonly'/i
    );

    const registry = new ProviderRegistry();
    registry.register(driver);
    const runner = new SimpleFlowRunner(dir, { registry });
    assert.throws(
      () =>
        runner.dryRun({
          cwd: dir,
          script: `flow bad-codex-synth
decision_provider codex
node s synthesize "Merge"
`,
        }),
      /does not support access='none'/i
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("access: partitionRunnableBatch isolates write and readonly nodes into separate batches", () => {
  const parsed = parseFlowScript(`flow rw-sep
node r1 agent readonly "Read 1"
node w1 agent "Write 1"
node r2 agent readonly "Read 2"
`);
  const first = partitionRunnableBatch(parsed, ["r1", "w1", "r2"]);
  assert.deepEqual(
    first.batch.map((n) => n.id),
    ["r1", "r2"]
  );
  assert.deepEqual(first.deferred, ["w1"]);
});
