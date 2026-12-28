import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SimpleFlowConfigSchema } from "../src/contracts/index.js";
import {
  buildDefaultProviderConfigs,
  parseQwenNdjson,
  ProviderRegistry,
  QwenCliDriver,
} from "../src/providers/index.js";

function createFakeCli(dir: string, name: string, scriptBody: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("providers-qwen: registered by default in ProviderRegistry and accepted by config schema", () => {
  const defaults = buildDefaultProviderConfigs();
  assert.ok(defaults.qwen);
  assert.equal(defaults.qwen.kind, "qwen");
  assert.equal(defaults.qwen.timeoutMs, 0);
  assert.equal(defaults.qwen.idleTimeoutMs, 1_800_000);
  assert.equal(defaults.qwen.simulateForkDegrade, false);

  const registry = new ProviderRegistry();
  assert.equal(registry.has("qwen"), true);
  const driver = registry.get("qwen");
  assert.equal(driver.kind, "qwen");
  assert.equal(driver.capabilities.supportsResume, true);
  assert.equal(driver.capabilities.supportsFork, true);
  assert.equal(driver.capabilities.supportsStreaming, true);
  assert.deepEqual(driver.capabilities.supportedAccess, ["none", "readonly", "write"]);

  const parsedCfg = SimpleFlowConfigSchema.parse({
    defaultCodingProvider: "qwen",
    providers: {
      "qwen-fast": {
        tier: "cli",
        kind: "qwen",
        model: "qwen-coder",
        extraArgs: ["--reasoning-effort", "low"],
      },
    },
  });
  assert.equal(parsedCfg.defaultCodingProvider, "qwen");
  assert.equal(parsedCfg.defaultDecisionProvider, "qwen");
  assert.equal(parsedCfg.providers["qwen-fast"]?.kind, "qwen");
});

test("providers-qwen: constructs argv across none/readonly/write, supports model/extraArgs/writeArgs and stdin prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-qwen-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-qwen",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "qwen-sid-1", model: "Qwen4-Max", tools: [] }));
console.log(JSON.stringify({ type: "system", subtype: "artifacts_update", artifacts: [], session_id: "qwen-sid-1" }));
console.log(JSON.stringify({ type: "system", subtype: "hook_diagnostics", diagnostics: [], session_id: "qwen-sid-1" }));
console.log(JSON.stringify({ type: "assistant", session_id: "qwen-sid-1", message: { role: "assistant", content: [{ type: "thinking", thinking: "analyzing request" }], usage: { input_tokens: 100, output_tokens: 12 } } }));
console.log(JSON.stringify({ type: "assistant", session_id: "qwen-sid-1", message: { role: "assistant", content: [{ type: "text", text: "preview-text" }], usage: { input_tokens: 100, output_tokens: 25 } } }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 420, session_id: "qwen-sid-1", result: JSON.stringify({ args, stdin }) }));`
    );

    const driver = new QwenCliDriver("qwen", {
      bin,
      model: "qwen4-max",
      extraArgs: ["--reasoning-effort", "high"],
      writeArgs: ["--add-dir", "/tmp/extra-dir"],
    });

    // 1. write mode: defaults to --permission-mode bypass_permissions, applies writeArgs, captures sessionId & stream
    let capturedSid: string | undefined;
    const streamed: Array<{ stream: string; chunk: string }> = [];
    const writeRes = await driver.invoke({
      providerId: "qwen",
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
        streamed.push(chunk);
      },
    });
    assert.equal(writeRes.sessionId, "qwen-sid-1");
    assert.equal(capturedSid, "qwen-sid-1");
    assert.equal(writeRes.rawEvents?.length, 6);
    assert.ok(streamed.some((s) => s.stream === "stdout" && s.chunk.includes('"type":"thinking"')));
    assert.ok(streamed.some((s) => s.stream === "assistant"));

    const writePayload = JSON.parse(writeRes.text) as { args: string[]; stdin: string };
    assert.equal(writePayload.args[0], "-p");
    assert.equal(writePayload.args[1], "--output-format");
    assert.equal(writePayload.args[2], "stream-json");
    assert.equal(writePayload.args[writePayload.args.indexOf("--model") + 1], "qwen4-max");
    assert.equal(writePayload.args[writePayload.args.indexOf("--permission-mode") + 1], "bypass_permissions");
    assert.equal(writePayload.args[writePayload.args.indexOf("--reasoning-effort") + 1], "high");
    assert.equal(writePayload.args[writePayload.args.indexOf("--add-dir") + 1], "/tmp/extra-dir");
    assert.ok(!writePayload.args.includes("--tools"));
    assert.ok(!writePayload.args.includes("--strict-mcp-config"));
    assert.equal(writePayload.stdin, "implement feature");

    // 2. readonly mode: enforces Read,Glob,Grep,Bash via --tools + --allowed-tools + --strict-mcp-config, no writeArgs, prepends READ-ONLY CONSTRAINT
    const roRes = await driver.invoke({
      providerId: "qwen",
      cwd: dir,
      stepId: "r1",
      stepType: "agent",
      prompt: "audit diff",
      sessionMode: "fresh",
      access: "readonly",
    });
    const roPayload = JSON.parse(roRes.text) as { args: string[]; stdin: string };
    assert.equal(roPayload.args[roPayload.args.indexOf("--tools") + 1], "Read,Glob,Grep,Bash");
    assert.equal(roPayload.args[roPayload.args.indexOf("--allowed-tools") + 1], "Read,Glob,Grep,Bash");
    assert.ok(roPayload.args.includes("--strict-mcp-config"));
    assert.ok(!roPayload.args.includes("--permission-mode"));
    assert.ok(!roPayload.args.includes("--add-dir"), "writeArgs must not leak into readonly");
    assert.match(roPayload.stdin, /READ-ONLY CONSTRAINT/);
    assert.match(roPayload.stdin, /audit diff/);

    // 3. none mode: hard zero-tool (--tools "" --strict-mcp-config), no writeArgs, no readonly constraint prefix
    const noneRes = await driver.invoke({
      providerId: "qwen",
      cwd: dir,
      stepId: "n1",
      stepType: "synthesize",
      prompt: "synthesize reports",
      sessionMode: "fresh",
      access: "none",
      model: "qwen-override",
    });
    const nonePayload = JSON.parse(noneRes.text) as { args: string[]; stdin: string };
    assert.equal(nonePayload.args[nonePayload.args.indexOf("--model") + 1], "qwen-override");
    assert.equal(nonePayload.args[nonePayload.args.indexOf("--tools") + 1], "");
    assert.ok(nonePayload.args.includes("--strict-mcp-config"));
    assert.ok(!nonePayload.args.includes("--allowed-tools"));
    assert.ok(!nonePayload.args.includes("--permission-mode"));
    assert.ok(!nonePayload.args.includes("--add-dir"));
    assert.equal(nonePayload.stdin, "synthesize reports");

    // 4. Explicit writeArgs permission flag suppresses default --permission-mode bypass_permissions
    const skipPermDriver = new QwenCliDriver("qwen-skip", {
      bin,
      writeArgs: ["--dangerously-skip-permissions"],
    });
    const skipRes = await skipPermDriver.invoke({
      providerId: "qwen-skip",
      cwd: dir,
      stepId: "w2",
      stepType: "agent",
      prompt: "edit",
      sessionMode: "fresh",
      access: "write",
    });
    const skipPayload = JSON.parse(skipRes.text) as { args: string[] };
    assert.ok(skipPayload.args.includes("--dangerously-skip-permissions"));
    assert.ok(!skipPayload.args.includes("--permission-mode"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-qwen: supports native resume and fork sessions and outputSchema JSON extraction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-qwen-sess-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-qwen-sess",
      `const args = process.argv.slice(2);
const isFork = args.includes("--fork-session");
const sid = isFork ? "qwen-fork-sid" : "qwen-prev-sid";
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sid }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: sid, result: JSON.stringify({ ok: true, args }) }));`
    );
    const driver = new QwenCliDriver("qwen", { bin });

    const resumeRes = await driver.invoke({
      providerId: "qwen",
      cwd: dir,
      stepId: "s-resume",
      stepType: "agent",
      prompt: "continue",
      sessionMode: "resume",
      sessionId: "qwen-prev-sid",
      access: "write",
    });
    assert.equal(resumeRes.sessionId, "qwen-prev-sid");
    assert.equal(resumeRes.degradedFromFork, undefined);
    const resumePayload = JSON.parse(resumeRes.text) as { args: string[] };
    assert.equal(resumePayload.args[resumePayload.args.indexOf("--resume") + 1], "qwen-prev-sid");
    assert.ok(!resumePayload.args.includes("--fork-session"));

    const forkRes = await driver.invoke({
      providerId: "qwen",
      cwd: dir,
      stepId: "s-fork",
      stepType: "agent",
      prompt: "branch audit",
      sessionMode: "fork",
      sessionId: "qwen-prev-sid",
      access: "readonly",
      outputSchema: "JsonObject",
    });
    assert.equal(forkRes.sessionId, "qwen-fork-sid");
    assert.equal(forkRes.degradedFromFork, undefined);
    assert.deepEqual((forkRes.data as { ok: boolean }).ok, true);
    const forkPayload = JSON.parse(forkRes.text) as { args: string[] };
    assert.equal(forkPayload.args[forkPayload.args.indexOf("--resume") + 1], "qwen-prev-sid");
    assert.ok(forkPayload.args.includes("--fork-session"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-qwen: handles exit-0 is_error result, stream error, assistant text fallback, empty NDJSON, and abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-qwen-err-"));
  try {
    // 1. parseQwenNdjson unit check on assistant text fallback
    const parsedFallback = parseQwenNdjson(
      [
        JSON.stringify({ type: "system", subtype: "init", session_id: "s-1" }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Line A" }] } }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Line B" }] } }),
        JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "s-1" }),
      ].join("\n")
    );
    assert.equal(parsedFallback.sessionId, "s-1");
    assert.equal(parsedFallback.text, "Line A\nLine B");

    // 2. Exit 0 with result.is_error === true and errors array MUST reject
    const resultErrBin = createFakeCli(
      dir,
      "res-err-qwen",
      `console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "q-e1" }));
console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["Main model not found. Run /auth to sign in."], session_id: "q-e1" }));`
    );
    await assert.rejects(
      () =>
        new QwenCliDriver("qwen", { bin: resultErrBin }).invoke({
          providerId: "qwen",
          cwd: dir,
          stepId: "e1",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "none",
        }),
      /Qwen CLI failed: Main model not found\. Run \/auth to sign in\./
    );

    // 3. Exit 0 with type === "error" MUST reject
    const streamErrBin = createFakeCli(
      dir,
      "stream-err-qwen",
      `console.log(JSON.stringify({ type: "error", message: "gateway unreachable" }));`
    );
    await assert.rejects(
      () =>
        new QwenCliDriver("qwen", { bin: streamErrBin }).invoke({
          providerId: "qwen",
          cwd: dir,
          stepId: "e2",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "none",
        }),
      /Qwen CLI error: gateway unreachable/
    );

    // 4. Empty structured response MUST reject
    const emptyBin = createFakeCli(
      dir,
      "empty-qwen",
      `console.error("qwen empty diag");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "q-empty" }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", session_id: "q-empty" }));`
    );
    await assert.rejects(
      () =>
        new QwenCliDriver("qwen", { bin: emptyBin }).invoke({
          providerId: "qwen",
          cwd: dir,
          stepId: "e3",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "none",
        }),
      /Qwen CLI completed without producing any assistant response\. \(stderr: qwen empty diag\)/
    );

    // 5. AbortSignal terminates hanging child cleanly
    const hangBin = createFakeCli(dir, "hang-qwen", `setTimeout(() => {}, 30000);`);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(
      () =>
        new QwenCliDriver("qwen", { bin: hangBin }).invoke({
          providerId: "qwen",
          cwd: dir,
          stepId: "e4",
          stepType: "agent",
          prompt: "hi",
          sessionMode: "fresh",
          access: "none",
          signal: ac.signal,
        }),
      /aborted by caller/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-qwen: validateAccess rejects conflicting permissions, variadic/comma tools, --add-dir, and managed flags", () => {
  // Unsafe permission modes in extraArgs
  for (const flagArgs of [
    ["--dangerously-skip-permissions"],
    ["--permission-mode", "bypass_permissions"],
    ["--permission-mode=accept_edits"],
    ["--permission-mode", "auto"],
    ["--permission-mode", "dont_ask"],
    ["--permission-mode", "bypassPermissions"],
    ["--add-dir", "/tmp/other"],
  ]) {
    const d = new QwenCliDriver("qwen-bad", { extraArgs: flagArgs });
    assert.throws(() => d.validateAccess("readonly"), /conflicting with access='readonly'/);
    assert.throws(() => d.validateAccess("none"), /conflicting with access='none'/);
    assert.doesNotThrow(() => d.validateAccess("write"));
  }

  // Safe permission mode 'default' is allowed in readonly/none
  const defaultPerm = new QwenCliDriver("qwen-def", { extraArgs: ["--permission-mode", "default"] });
  assert.doesNotThrow(() => defaultPerm.validateAccess("readonly"));
  assert.doesNotThrow(() => defaultPerm.validateAccess("none"));

  // Comma-separated and variadic space-separated --tools checks
  const roToolsComma = new QwenCliDriver("qwen-ro-c", { extraArgs: ["--tools", "Read,Glob"] });
  assert.doesNotThrow(() => roToolsComma.validateAccess("readonly"));
  assert.throws(() => roToolsComma.validateAccess("none"), /conflicting with access='none'/);

  const badToolsComma = new QwenCliDriver("qwen-bad-c", { extraArgs: ["--tools", "Read,Write"] });
  assert.throws(() => badToolsComma.validateAccess("readonly"), /non-readonly tool\(s\) \[Write\]/);
  assert.throws(() => badToolsComma.validateAccess("none"), /conflicting with access='none'/);

  const badToolsVariadic = new QwenCliDriver("qwen-bad-v", { extraArgs: ["--tools", "Read", "Edit", "--strict-mcp-config"] });
  assert.throws(() => badToolsVariadic.validateAccess("readonly"), /non-readonly tool\(s\) \[Edit\]/);
  assert.throws(() => badToolsVariadic.validateAccess("none"), /conflicting with access='none'/);

  // --allowed-tools checks
  const badAllowed = new QwenCliDriver("qwen-allow-bad", { extraArgs: ["--allowed-tools", "Read,Edit"] });
  assert.throws(() => badAllowed.validateAccess("readonly"), /non-readonly allowed tool\(s\) \[Edit\]/);
  assert.throws(() => badAllowed.validateAccess("none"), /conflicting with access='none'/);

  const roAllowed = new QwenCliDriver("qwen-allow-ro", { extraArgs: ["--allowed-tools", "Read,Grep"] });
  assert.doesNotThrow(() => roAllowed.validateAccess("readonly"));
  assert.throws(() => roAllowed.validateAccess("none"), /conflicting with access='none'/);

  // Managed flags rejected in both extraArgs and writeArgs
  const outFmt = new QwenCliDriver("qwen-out", { extraArgs: ["-o", "json"] });
  assert.throws(() => outFmt.validateAccess("write"), /manages '--output-format stream-json' automatically/);

  const interactive = new QwenCliDriver("qwen-int", { writeArgs: ["--prompt-interactive", "hi"] });
  assert.throws(() => interactive.validateAccess("write"), /runs non-interactively with '-p'/);
});
