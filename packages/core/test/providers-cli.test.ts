import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AntigravityCliDriver,
  ClaudeCliDriver,
  CodexCliDriver,
  MockCliDriver,
  PiCliDriver,
} from "../src/providers/index.js";

function createFakeCli(dir: string, name: string, scriptBody: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("providers-cli: MockCliDriver supports resume and fork degradation", async () => {
  const driver = new MockCliDriver("mock", { simulateForkDegrade: true });
  const r1 = await driver.invoke({
    providerId: "mock",
    cwd: process.cwd(),
    stepId: "draft",
    stepType: "agent",
    prompt: "Build feature",
    sessionMode: "fresh",
  });
  assert.ok(r1.sessionId);

  const r2 = await driver.invoke({
    providerId: "mock",
    cwd: process.cwd(),
    stepId: "forked",
    stepType: "agent",
    prompt: "Audit",
    sessionMode: "fork",
    sessionId: r1.sessionId,
  });
  assert.equal(r2.degradedFromFork, true);

  const r3 = await driver.invoke({
    providerId: "mock",
    cwd: process.cwd(),
    stepId: "resumed",
    stepType: "agent",
    prompt: "Challenge",
    sessionMode: "resume",
    sessionId: r1.sessionId,
  });
  assert.equal(r3.sessionId, r1.sessionId);
});

test("providers-cli: ClaudeCliDriver passes flags for fresh, resume, and fork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-claude-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-claude",
      `const args = process.argv.slice(2);
console.log(JSON.stringify({ type: "assistant", session_id: "c-sess-99", message: { content: [{ type: "text", text: "ARGS:" + JSON.stringify(args) }] } }));
console.log(JSON.stringify({ type: "result", session_id: "c-sess-99", result: "ARGS:" + JSON.stringify(args) }));`
    );
    const driver = new ClaudeCliDriver("claude", { bin });
    const res = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "s1",
      stepType: "agent",
      prompt: "hello",
      sessionMode: "fork",
      sessionId: "prev-1",
    });
    assert.equal(res.sessionId, "c-sess-99");
    assert.match(res.text, /--resume/);
    assert.match(res.text, /--fork-session/);
    assert.match(res.text, /--output-format/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: CodexCliDriver degrades fork to fresh with summary and parses JSONL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-codex-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-codex",
      `const args = process.argv.slice(2);
console.log(JSON.stringify({ type: "thread.started", thread_id: "codex-t-1" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "GOT:" + args.join("|") } }));`
    );
    const driver = new CodexCliDriver("codex", { bin });
    const forkRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "s2",
      stepType: "agent",
      prompt: "audit it",
      sessionMode: "fork",
      sessionId: "orig-t",
      resumeSummary: "Summary from prior step",
    });
    assert.equal(forkRes.degradedFromFork, true);
    assert.equal(forkRes.sessionId, "codex-t-1");
    assert.match(forkRes.text, /Summary from prior step/);

    const resumeRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "s3",
      stepType: "agent",
      prompt: "continue",
      sessionMode: "resume",
      sessionId: "codex-t-1",
    });
    assert.match(
      resumeRes.text,
      /exec\|--json\|-s\|workspace-write\|-c\|approval_policy="never"\|resume\|codex-t-1\|continue/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: PiCliDriver supports none/readonly/write, real pi --mode json NDJSON, --session, --fork, and timeout abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-pi-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-pi",
      `const args = process.argv.slice(2);
console.log(JSON.stringify({ type: "session", version: 3, id: "pi-sess-42", timestamp: "2026-12-07T00:00:00Z" }));
console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "PARTIAL" } }));
const msg = { role: "assistant", content: [{ type: "text", text: "PI:" + JSON.stringify(args) }] };
console.log(JSON.stringify({ type: "message_end", message: msg }));
console.log(JSON.stringify({ type: "turn_end", message: msg }));`
    );
    const driver = new PiCliDriver("pi", { bin, writeArgs: ["--thinking", "high"] });
    let capturedSid: string | undefined;
    const noneRes = await driver.invoke({
      providerId: "pi",
      cwd: dir,
      stepId: "p0",
      stepType: "synthesize",
      prompt: "merge",
      sessionMode: "fresh",
      access: "none",
      onSessionId: (sid) => {
        capturedSid = sid;
      },
    });
    assert.equal(noneRes.sessionId, "pi-sess-42");
    assert.equal(capturedSid, "pi-sess-42");
    const noneArgs = JSON.parse(noneRes.text.replace(/^PI:/, "")) as string[];
    assert.ok(noneArgs.includes("--no-tools"));
    assert.ok(!noneArgs.includes("--thinking"));
    assert.equal(noneArgs[noneArgs.length - 2], "-p");
    assert.equal(noneArgs[noneArgs.length - 1], "merge");

    const roRes = await driver.invoke({
      providerId: "pi",
      cwd: dir,
      stepId: "p1",
      stepType: "agent",
      prompt: "check",
      sessionMode: "fork",
      sessionId: "pi-10",
      access: "readonly",
    });
    const roArgs = JSON.parse(roRes.text.replace(/^PI:/, "")) as string[];
    assert.equal(roArgs[roArgs.indexOf("--tools") + 1], "read,bash,grep,find,ls");
    assert.equal(roArgs[roArgs.indexOf("--fork") + 1], "pi-10");
    assert.match(roArgs[roArgs.length - 1] ?? "", /READ-ONLY CONSTRAINT/);
    assert.ok(!roArgs.includes("--thinking"));

    const writeRes = await driver.invoke({
      providerId: "pi",
      cwd: dir,
      stepId: "p1w",
      stepType: "agent",
      prompt: "edit",
      sessionMode: "resume",
      sessionId: "pi-sess-42",
      access: "write",
    });
    const writeArgs = JSON.parse(writeRes.text.replace(/^PI:/, "")) as string[];
    assert.equal(writeArgs[writeArgs.indexOf("--session") + 1], "pi-sess-42");
    assert.ok(writeArgs.includes("--thinking"));
    assert.equal(writeArgs[writeArgs.length - 2], "-p");

    const badDriver = new PiCliDriver("pi-bad", { bin, extraArgs: ["--tools", "read,edit"] });
    assert.throws(() => badDriver.validateAccess("readonly"), /non-readonly tool/i);
    assert.throws(() => badDriver.validateAccess("none"), /conflicting with access='none'/i);

    const slowBin = createFakeCli(dir, "slow-pi", `setTimeout(() => {}, 5000);`);
    const slowDriver = new PiCliDriver("pi", { bin: slowBin });
    await assert.rejects(
      () =>
        slowDriver.invoke({
          providerId: "pi",
          cwd: dir,
          stepId: "p2",
          stepType: "agent",
          prompt: "wait",
          sessionMode: "fresh",
          timeoutMs: 80,
        }),
      /timed out/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: AntigravityCliDriver enforces -p last, access modes, resume, fork degrade, and stream-json parsing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-agy-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-agy",
      `const args = process.argv.slice(2);
console.log(JSON.stringify({ conversation_id: "agy-conv-7", event: "init" }));
console.log(JSON.stringify({ result: { conversation_id: "agy-conv-7", status: "SUCCESS", response: JSON.stringify(args) } }));`
    );
    const driver = new AntigravityCliDriver("antigravity", { bin });

    let capturedSid: string | undefined;
    const roRes = await driver.invoke({
      providerId: "antigravity",
      cwd: dir,
      stepId: "a1",
      stepType: "agent",
      prompt: "audit repo",
      sessionMode: "fresh",
      access: "readonly",
      onSessionId: (sid) => {
        capturedSid = sid;
      },
    });
    assert.equal(roRes.sessionId, "agy-conv-7");
    assert.equal(capturedSid, "agy-conv-7");
    const roArgs = JSON.parse(roRes.text) as string[];
    assert.equal(roArgs[0], "--output-format");
    assert.equal(roArgs[1], "stream-json");
    assert.ok(!roArgs.includes("--mode"), "readonly must not pass --mode plan");
    assert.equal(
      roArgs[roArgs.indexOf("--settings") + 1],
      JSON.stringify({ permissions: { allow: ["read_file", "command"], deny: ["write_file", "edit_file"] } })
    );
    assert.equal(roArgs[roArgs.length - 2], "-p", "-p must be placed last before prompt");
    assert.match(roArgs[roArgs.length - 1] ?? "", /READ-ONLY CONSTRAINT/);

    const resumeRes = await driver.invoke({
      providerId: "antigravity",
      cwd: dir,
      stepId: "a2",
      stepType: "agent",
      prompt: "follow up",
      sessionMode: "resume",
      sessionId: "agy-conv-7",
      access: "write",
    });
    const resumeArgs = JSON.parse(resumeRes.text) as string[];
    assert.equal(resumeArgs[resumeArgs.indexOf("--resume") + 1], "agy-conv-7");
    assert.equal(resumeArgs[resumeArgs.indexOf("--mode") + 1], "auto");
    assert.equal(resumeArgs[resumeArgs.length - 2], "-p");
    assert.equal(resumeArgs[resumeArgs.length - 1], "follow up");

    const forkRes = await driver.invoke({
      providerId: "antigravity",
      cwd: dir,
      stepId: "a3",
      stepType: "agent",
      prompt: "forked audit",
      sessionMode: "fork",
      sessionId: "agy-conv-7",
      resumeSummary: "Prior findings",
      access: "none",
    });
    assert.equal(forkRes.degradedFromFork, true);
    const forkArgs = JSON.parse(forkRes.text) as string[];
    assert.ok(!forkArgs.includes("--resume"));
    assert.ok(!forkArgs.includes("--mode"), "none must not pass --mode plan");
    assert.equal(
      forkArgs[forkArgs.indexOf("--settings") + 1],
      JSON.stringify({ permissions: { deny: ["read_file", "write_file", "edit_file", "command"] } })
    );
    assert.match(forkArgs[forkArgs.length - 1] ?? "", /NO-EDIT CONSTRAINT/);
    assert.match(forkArgs[forkArgs.length - 1] ?? "", /Prior findings/);

    const unsafeDriver = new AntigravityCliDriver("agy-unsafe", { bin, extraArgs: ["--mode", "accept-edits"] });
    assert.throws(() => unsafeDriver.validateAccess("readonly"), /conflicting with access='readonly'/i);

    const settingsConflictDriver = new AntigravityCliDriver("agy-settings-conflict", {
      bin,
      extraArgs: ["--settings", '{"permissions":{"allow":["write_file"]}}'],
    });
    assert.throws(() => settingsConflictDriver.validateAccess("readonly"), /manages '--settings' permissions/i);
    assert.throws(() => settingsConflictDriver.validateAccess("none"), /manages '--settings' permissions/i);
    assert.doesNotThrow(() => settingsConflictDriver.validateAccess("write"));

    const errBin = createFakeCli(
      dir,
      "err-agy",
      `console.log(JSON.stringify({ result: { status: "ERROR", response: "boom" } }));`
    );
    const errDriver = new AntigravityCliDriver("agy-err", { bin: errBin });
    await assert.rejects(
      () =>
        errDriver.invoke({
          providerId: "agy-err",
          cwd: dir,
          stepId: "a4",
          stepType: "agent",
          prompt: "fail",
          sessionMode: "fresh",
        }),
      /returned status 'ERROR'/
    );

    const deniedBin = createFakeCli(
      dir,
      "denied-agy",
      `console.error("permission denied in print mode");
console.log(JSON.stringify({ conversation_id: "agy-denied-1", event: "init" }));
console.log(JSON.stringify({ result: { conversation_id: "agy-denied-1", status: "SUCCESS", response: "", denied_actions: [{ action: "read_file", display_name: "Read File" }, { action: "command", display_name: "Run Command" }, { action: "read_file" }] } }));`
    );
    const deniedDriver = new AntigravityCliDriver("agy-denied", { bin: deniedBin });
    await assert.rejects(
      () =>
        deniedDriver.invoke({
          providerId: "agy-denied",
          cwd: dir,
          stepId: "a5",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /tool permission was denied in headless mode: \[read_file, command\]\. \(stderr: permission denied in print mode\)/
    );

    const emptyAgyBin = createFakeCli(
      dir,
      "empty-agy",
      `console.error("empty turn diag");
console.log(JSON.stringify({ conversation_id: "agy-empty-1", event: "init" }));
console.log(JSON.stringify({ result: { conversation_id: "agy-empty-1", status: "SUCCESS", response: "" } }));`
    );
    const emptyAgyDriver = new AntigravityCliDriver("agy-empty", { bin: emptyAgyBin });
    await assert.rejects(
      () =>
        emptyAgyDriver.invoke({
          providerId: "agy-empty",
          cwd: dir,
          stepId: "a6",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /Antigravity CLI completed without producing any assistant response\. \(stderr: empty turn diag\)/
    );

    const plainAgyBin = createFakeCli(dir, "plain-agy", `console.log("plain non-json text");`);
    const plainAgyDriver = new AntigravityCliDriver("agy-plain", { bin: plainAgyBin });
    const plainRes = await plainAgyDriver.invoke({
      providerId: "agy-plain",
      cwd: dir,
      stepId: "a7",
      stepType: "agent",
      prompt: "hi",
      sessionMode: "fresh",
      access: "readonly",
    });
    assert.equal(plainRes.text, "plain non-json text");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: all CLI drivers reject structured NDJSON streams with empty assistant text instead of falling back to raw stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-empty-ndjson-"));
  try {
    const emptyClaudeBin = createFakeCli(
      dir,
      "empty-claude",
      `console.error("claude silent diag");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "c-empty-1" }));
console.log(JSON.stringify({ type: "result", session_id: "c-empty-1", result: "" }));`
    );
    const claudeDriver = new ClaudeCliDriver("claude", { bin: emptyClaudeBin });
    await assert.rejects(
      () =>
        claudeDriver.invoke({
          providerId: "claude",
          cwd: dir,
          stepId: "c1",
          stepType: "agent",
          prompt: "review",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /Claude CLI completed without producing any assistant response\. \(stderr: claude silent diag\)/
    );

    const emptyCodexBin = createFakeCli(
      dir,
      "empty-codex",
      `console.error("codex silent diag");
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-empty-1" }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 0 } }));`
    );
    const codexDriver = new CodexCliDriver("codex", { bin: emptyCodexBin });
    await assert.rejects(
      () =>
        codexDriver.invoke({
          providerId: "codex",
          cwd: dir,
          stepId: "x1",
          stepType: "agent",
          prompt: "review",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /Codex CLI completed without producing any assistant response\. \(stderr: codex silent diag\)/
    );

    const emptyPiBin = createFakeCli(
      dir,
      "empty-pi",
      `console.error("pi silent diag");
console.log(JSON.stringify({ type: "session", version: 3, id: "pi-empty-1" }));
console.log(JSON.stringify({ type: "turn_end", message: { role: "assistant", content: [] } }));`
    );
    const piDriver = new PiCliDriver("pi", { bin: emptyPiBin });
    await assert.rejects(
      () =>
        piDriver.invoke({
          providerId: "pi",
          cwd: dir,
          stepId: "p1",
          stepType: "agent",
          prompt: "review",
          sessionMode: "fresh",
          access: "readonly",
        }),
      /Pi CLI completed without producing any assistant response\. \(stderr: pi silent diag\)/
    );

    // Non-JSON plain-text stdout still works when 0 structured events were parsed
    const plainBin = createFakeCli(dir, "plain-out", `console.log("plain stdout response");`);
    for (const [label, driver] of [
      ["claude", new ClaudeCliDriver("claude", { bin: plainBin })],
      ["codex", new CodexCliDriver("codex", { bin: plainBin })],
      ["pi", new PiCliDriver("pi", { bin: plainBin })],
    ] as const) {
      const res = await driver.invoke({
        providerId: label,
        cwd: dir,
        stepId: `plain-${label}`,
        stepType: "agent",
        prompt: "hi",
        sessionMode: "fresh",
        access: "readonly",
      });
      assert.equal(res.text, "plain stdout response");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
