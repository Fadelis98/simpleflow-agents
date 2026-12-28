import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import {
  buildDefaultProviderConfigs,
  buildDshPatchYaml,
  DSH_NONE_DISABLED_PLUGINS,
  DshCliDriver,
  parseDshModelSpec,
  ProviderRegistry,
} from "../src/providers/index.js";

function createFakeCli(dir: string, name: string, scriptBody: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("providers-dsh: registered by default in ProviderRegistry with expected capabilities and timeout defaults", () => {
  const defaults = buildDefaultProviderConfigs();
  assert.ok(defaults.dsh);
  assert.equal(defaults.dsh.kind, "dsh");
  assert.equal(defaults.dsh.timeoutMs, 0);
  assert.equal(defaults.dsh.idleTimeoutMs, 1_800_000);
  assert.equal(defaults.dsh.simulateForkDegrade, true);

  const registry = new ProviderRegistry();
  assert.equal(registry.has("dsh"), true);
  const driver = registry.get("dsh");
  assert.equal(driver.kind, "dsh");
  assert.equal(driver.capabilities.supportsResume, true);
  assert.equal(driver.capabilities.supportsFork, false);
  assert.equal(driver.capabilities.supportsStreaming, true);
  assert.deepEqual(driver.capabilities.supportedAccess, ["none", "readonly", "write"]);
});

test("providers-dsh: parseDshModelSpec and buildDshPatchYaml handle default route, custom provider/model, and zero-tool plugins", () => {
  assert.equal(parseDshModelSpec(undefined), undefined);
  assert.equal(parseDshModelSpec("   "), undefined);
  assert.deepEqual(parseDshModelSpec("deepseek-v4-pro"), {
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
  });
  assert.deepEqual(parseDshModelSpec("intranet/deepseek-chat"), {
    provider: "intranet",
    model: "deepseek-chat",
  });
  assert.deepEqual(parseDshModelSpec("openrouter/deepseek/deepseek-r1"), {
    provider: "openrouter",
    model: "deepseek/deepseek-r1",
  });
  assert.throws(() => parseDshModelSpec("/bad-model"), /Invalid dsh model/);
  assert.throws(() => parseDshModelSpec("bad-provider/"), /Invalid dsh model/);

  assert.equal(buildDshPatchYaml({ access: "write" }), undefined);
  assert.equal(buildDshPatchYaml({ access: "readonly" }), undefined);

  const noneYaml = buildDshPatchYaml({ access: "none", model: "intranet/deepseek-v4-pro" });
  assert.ok(noneYaml);
  const parsed = parseYaml(noneYaml) as Array<{ id: string; disabled?: boolean; config?: Record<string, unknown> }>;
  assert.equal(parsed.length, DSH_NONE_DISABLED_PLUGINS.length + 1);
  for (const pluginId of DSH_NONE_DISABLED_PLUGINS) {
    const entry = parsed.find((e) => e.id === pluginId);
    assert.ok(entry && entry.disabled === true, `expected ${pluginId} to be disabled`);
  }
  const modelEntry = parsed.find((e) => e.id === "agent-default-model");
  assert.deepEqual(modelEntry?.config, { provider: "intranet", model: "deepseek-v4-pro" });
});

test("providers-dsh: enforces argv ordering (user --patch + temp --patch before --json, app flags after), 3 access modes, and temp patch cleanup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-dsh-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-dsh",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const patches = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--patch" && args[i + 1]) {
    const p = args[i + 1];
    patches.push({ path: p, content: p.includes("simpleflow-dsh-patch-") ? readFileSync(p, "utf8") : null });
    i += 1;
  } else if (args[i].startsWith("--patch=")) {
    const p = args[i].slice("--patch=".length);
    patches.push({ path: p, content: p.includes("simpleflow-dsh-patch-") ? readFileSync(p, "utf8") : null });
  }
}
console.log(JSON.stringify({ type: "session", sessionId: "session-dsh-1", cwd: process.cwd() }));
console.log(JSON.stringify({ type: "thinking", text: "planning changes" }));
console.log(JSON.stringify({ type: "text", text: "truncated-preview" }));
console.log(JSON.stringify({ type: "status", phase: "turn_end", turn: 1 }));
console.log(JSON.stringify({ type: "final", sessionId: "session-dsh-1", reason: { kind: "completed" }, text: JSON.stringify({ args, stdin, patches }) }));`
    );

    // 1. write mode with user --patch (both forms) + writeArgs --add-dir + model
    const writeDriver = new DshCliDriver("dsh", {
      bin,
      model: "intranet/deepseek-v4-pro",
      extraArgs: ["--patch", "/tmp/gw-a.yml", "--patch=/tmp/gw-b.yml"],
      writeArgs: ["--add-dir", "/repo/.git"],
    });
    let capturedSid: string | undefined;
    const streamedChunks: Array<{ stream: string; chunk: string }> = [];
    const writeRes = await writeDriver.invoke({
      providerId: "dsh",
      cwd: dir,
      stepId: "w1",
      stepType: "agent",
      prompt: "implement feature",
      sessionMode: "fresh",
      access: "write",
      onSessionId: (sid) => {
        capturedSid = sid;
      },
      onStream: (chunk) => {
        streamedChunks.push(chunk);
      },
    });
    assert.equal(writeRes.sessionId, "session-dsh-1");
    assert.equal(capturedSid, "session-dsh-1");
    assert.equal(writeRes.rawEvents?.length, 5);
    assert.ok(streamedChunks.some((c) => c.stream === "stdout" && c.chunk.includes('"type":"thinking"')));
    assert.ok(streamedChunks.some((c) => c.stream === "stdout" && c.chunk.includes('"type":"text"')));
    assert.ok(streamedChunks.some((c) => c.stream === "assistant"));

    const writePayload = JSON.parse(writeRes.text) as {
      args: string[];
      stdin: string;
      patches: Array<{ path: string; content: string | null }>;
    };
    const jsonIdx = writePayload.args.indexOf("--json");
    assert.equal(writePayload.args[0], "--profile");
    assert.equal(writePayload.args[1], "headless");
    assert.ok(jsonIdx > 2, "--json must appear after launcher flags");
    const patchIndices = writePayload.args
      .map((a, idx) => (a === "--patch" || a.startsWith("--patch=") ? idx : -1))
      .filter((idx) => idx >= 0);
    assert.equal(patchIndices.length, 3, "expected 2 user patches + 1 generated temp patch");
    for (const pIdx of patchIndices) {
      assert.ok(pIdx > 1 && pIdx < jsonIdx, "all --patch flags must appear between --profile headless and --json");
    }
    assert.equal(writePayload.patches[0]?.path, "/tmp/gw-a.yml");
    assert.equal(writePayload.patches[1]?.path, "/tmp/gw-b.yml");
    const tempWritePatch = writePayload.patches[2]!;
    assert.ok(tempWritePatch.content);
    const parsedWritePatch = parseYaml(tempWritePatch.content) as Array<{ id: string; config?: Record<string, unknown> }>;
    assert.equal(parsedWritePatch.length, 1);
    assert.deepEqual(parsedWritePatch[0], {
      id: "agent-default-model",
      config: { provider: "intranet", model: "deepseek-v4-pro" },
    });
    assert.equal(existsSync(tempWritePatch.path), false, "temp patch file must be removed in finally");
    assert.equal(writePayload.args[writePayload.args.indexOf("--permission-mode") + 1], "workspace-write");
    assert.equal(writePayload.args[writePayload.args.indexOf("--approval-policy") + 1], "never");
    assert.ok(writePayload.args.indexOf("--add-dir") > jsonIdx, "--add-dir must appear after --json");
    assert.equal(writePayload.args[writePayload.args.length - 1], "-");
    assert.equal(writePayload.stdin, "implement feature");

    // 2. readonly mode: no writeArgs, no temp patch when no model, READ-ONLY CONSTRAINT prepended
    const roDriver = new DshCliDriver("dsh", {
      bin,
      writeArgs: ["--add-dir", "/repo/.git"],
    });
    const roRes = await roDriver.invoke({
      providerId: "dsh",
      cwd: dir,
      stepId: "r1",
      stepType: "agent",
      prompt: "audit code",
      sessionMode: "fresh",
      access: "readonly",
    });
    const roPayload = JSON.parse(roRes.text) as { args: string[]; stdin: string; patches: unknown[] };
    assert.equal(roPayload.patches.length, 0);
    assert.equal(roPayload.args[roPayload.args.indexOf("--permission-mode") + 1], "read-only");
    assert.equal(roPayload.args[roPayload.args.indexOf("--approval-policy") + 1], "never");
    assert.ok(!roPayload.args.includes("--add-dir"), "writeArgs must not apply to readonly");
    assert.match(roPayload.stdin, /READ-ONLY CONSTRAINT/);
    assert.match(roPayload.stdin, /audit code/);

    // 3. none mode: disables all 15 tool plugins in temp patch + cleans up temp file
    const noneRes = await roDriver.invoke({
      providerId: "dsh",
      cwd: dir,
      stepId: "n1",
      stepType: "synthesize",
      prompt: "synthesize findings",
      sessionMode: "fresh",
      access: "none",
      model: "deepseek-flash",
    });
    const nonePayload = JSON.parse(noneRes.text) as {
      args: string[];
      stdin: string;
      patches: Array<{ path: string; content: string | null }>;
    };
    assert.equal(nonePayload.patches.length, 1);
    const nonePatch = nonePayload.patches[0]!;
    assert.ok(nonePatch.content);
    const parsedNonePatch = parseYaml(nonePatch.content) as Array<{ id: string; disabled?: boolean; config?: Record<string, unknown> }>;
    assert.equal(parsedNonePatch.length, 16);
    for (const id of DSH_NONE_DISABLED_PLUGINS) {
      assert.ok(parsedNonePatch.some((row) => row.id === id && row.disabled === true), `missing disabled ${id}`);
    }
    assert.deepEqual(
      parsedNonePatch.find((row) => row.id === "agent-default-model")?.config,
      { provider: "deepseek-official", model: "deepseek-flash" }
    );
    assert.equal(existsSync(nonePatch.path), false, "none-mode temp patch file must be cleaned up");
    assert.equal(nonePayload.args[nonePayload.args.indexOf("--permission-mode") + 1], "read-only");
    assert.equal(nonePayload.args[nonePayload.args.indexOf("--approval-policy") + 1], "never");
    assert.equal(nonePayload.stdin, "synthesize findings");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-dsh: resume passes --session-id, fork degrades gracefully, and temp patch cleans up on failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-dsh-sess-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-dsh-sess",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
console.log(JSON.stringify({ type: "session", sessionId: "session-dsh-2", cwd: process.cwd() }));
console.log(JSON.stringify({ type: "final", sessionId: "session-dsh-2", reason: { kind: "completed" }, text: JSON.stringify({ args, stdin }) }));`
    );
    const driver = new DshCliDriver("dsh", { bin });

    const resumeRes = await driver.invoke({
      providerId: "dsh",
      cwd: dir,
      stepId: "s-resume",
      stepType: "agent",
      prompt: "continue work",
      sessionMode: "resume",
      sessionId: "session-prev-42",
      access: "write",
    });
    const resumePayload = JSON.parse(resumeRes.text) as { args: string[]; stdin: string };
    assert.equal(resumePayload.args[resumePayload.args.indexOf("--session-id") + 1], "session-prev-42");
    assert.ok(resumePayload.args.indexOf("--session-id") > resumePayload.args.indexOf("--json"));
    assert.equal(resumePayload.stdin, "continue work");

    const forkRes = await driver.invoke({
      providerId: "dsh",
      cwd: dir,
      stepId: "s-fork",
      stepType: "agent",
      prompt: "audit fork",
      sessionMode: "fork",
      sessionId: "session-prev-42",
      resumeSummary: "Summary from earlier step",
      access: "readonly",
    });
    assert.equal(forkRes.degradedFromFork, true);
    const forkPayload = JSON.parse(forkRes.text) as { args: string[]; stdin: string };
    assert.ok(!forkPayload.args.includes("--session-id"));
    assert.match(forkPayload.stdin, /READ-ONLY CONSTRAINT/);
    assert.match(forkPayload.stdin, /Summary from earlier step/);
    assert.match(forkPayload.stdin, /audit fork/);

    // Verify temp patch is cleaned up even when CLI exits non-zero
    const recordedPathFile = join(dir, "patch-path.txt");
    const failBin = createFakeCli(
      dir,
      "fail-dsh",
      `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const idx = args.indexOf("--patch");
if (idx >= 0 && args[idx + 1]) writeFileSync(${JSON.stringify(recordedPathFile)}, args[idx + 1], "utf8");
console.log(JSON.stringify({ type: "final", sessionId: "s-fail", reason: { kind: "error", error: { code: "MISSING_CREDENTIAL", message: "no DEEPSEEK_API_KEY" } }, text: "" }));
process.exit(1);`
    );
    const failDriver = new DshCliDriver("dsh-fail", { bin: failBin });
    await assert.rejects(
      () =>
        failDriver.invoke({
          providerId: "dsh-fail",
          cwd: dir,
          stepId: "s-fail",
          stepType: "synthesize",
          prompt: "hello",
          sessionMode: "fresh",
          access: "none",
        }),
      /DSH CLI exited with code 1: MISSING_CREDENTIAL: no DEEPSEEK_API_KEY/
    );
    const createdPatchPath = (await import("node:fs")).readFileSync(recordedPathFile, "utf8").trim();
    assert.ok(createdPatchPath.includes("simpleflow-dsh-patch-"));
    assert.equal(existsSync(createdPatchPath), false, "temp patch must be deleted even after CLI failure");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-dsh: handles final reason.kind=error, stream error event, text fallback, empty NDJSON, and access guardrails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-dsh-err-"));
  try {
    // 1. Exit 0 with final reason.kind === "error" MUST still fail!
    const finalErrBin = createFakeCli(
      dir,
      "final-err-dsh",
      `console.log(JSON.stringify({ type: "session", sessionId: "s-e1" }));
console.log(JSON.stringify({ type: "final", sessionId: "s-e1", reason: { kind: "error", error: { code: "RATE_LIMIT", message: "429 upstream quota exceeded" } }, text: "partial text" }));`
    );
    const finalErrDriver = new DshCliDriver("dsh", { bin: finalErrBin });
    await assert.rejects(
      () =>
        finalErrDriver.invoke({
          providerId: "dsh",
          cwd: dir,
          stepId: "e1",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /DSH CLI failed: RATE_LIMIT: 429 upstream quota exceeded/
    );

    // 2. Exit 0 with {"type":"error","message":...} MUST fail
    const streamErrBin = createFakeCli(
      dir,
      "stream-err-dsh",
      `console.log(JSON.stringify({ type: "error", message: "unknown session id" }));`
    );
    const streamErrDriver = new DshCliDriver("dsh", { bin: streamErrBin });
    await assert.rejects(
      () =>
        streamErrDriver.invoke({
          providerId: "dsh",
          cwd: dir,
          stepId: "e2",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /DSH CLI error: unknown session id/
    );

    // 3. Fallback to accumulated `text` events when `final` has no text
    const textOnlyBin = createFakeCli(
      dir,
      "text-only-dsh",
      `console.log(JSON.stringify({ type: "session", sessionId: "s-t1" }));
console.log(JSON.stringify({ type: "text", text: "Part one" }));
console.log(JSON.stringify({ type: "text", text: "Part two" }));
console.log(JSON.stringify({ type: "final", sessionId: "s-t1", reason: { kind: "completed" }, text: "" }));`
    );
    const textOnlyRes = await new DshCliDriver("dsh", { bin: textOnlyBin }).invoke({
      providerId: "dsh",
      cwd: dir,
      stepId: "t1",
      stepType: "agent",
      prompt: "hi",
      sessionMode: "fresh",
      access: "readonly",
    });
    assert.equal(textOnlyRes.text, "Part one\nPart two");

    // 4. Structured NDJSON stream with empty text rejects
    const emptyBin = createFakeCli(
      dir,
      "empty-dsh",
      `console.error("dsh empty diag");
console.log(JSON.stringify({ type: "session", sessionId: "s-empty" }));
console.log(JSON.stringify({ type: "final", sessionId: "s-empty", reason: { kind: "completed" }, text: "" }));`
    );
    await assert.rejects(
      () =>
        new DshCliDriver("dsh", { bin: emptyBin }).invoke({
          providerId: "dsh",
          cwd: dir,
          stepId: "e3",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /DSH CLI completed without producing any assistant response\. \(stderr: dsh empty diag\)/
    );

    // 5. Access guardrails reject unsafe --permission-mode / --add-dir / --profile in extraArgs
    const dangerDriver = new DshCliDriver("dsh-danger", {
      extraArgs: ["--permission-mode", "danger-full-access"],
    });
    assert.throws(() => dangerDriver.validateAccess("readonly"), /conflicting with access='readonly'/);
    assert.throws(() => dangerDriver.validateAccess("none"), /conflicting with access='none'/);
    assert.doesNotThrow(() => dangerDriver.validateAccess("write"));

    const wsWriteDriver = new DshCliDriver("dsh-ws", {
      extraArgs: ["--permission-mode=workspace-write"],
    });
    assert.throws(() => wsWriteDriver.validateAccess("readonly"), /conflicting with access='readonly'/);
    assert.throws(() => wsWriteDriver.validateAccess("none"), /conflicting with access='none'/);

    const addDirDriver = new DshCliDriver("dsh-adddir", {
      extraArgs: ["--add-dir", "/tmp/other"],
    });
    assert.throws(() => addDirDriver.validateAccess("readonly"), /conflicting with access='readonly'/);
    assert.throws(() => addDirDriver.validateAccess("none"), /conflicting with access='none'/);
    assert.doesNotThrow(() => addDirDriver.validateAccess("write"));

    const profileDriver = new DshCliDriver("dsh-prof", { extraArgs: ["--profile", "tui"] });
    assert.throws(() => profileDriver.validateAccess("write"), /manages '--profile headless' automatically/);

    const danglingPatchDriver = new DshCliDriver("dsh-patch", { extraArgs: ["--patch"] });
    assert.throws(() => danglingPatchDriver.validateAccess("write"), /'--patch' flag is missing a file path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
