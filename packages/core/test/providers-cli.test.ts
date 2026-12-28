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

test("providers-cli: ClaudeCliDriver passes flags for fresh, resume, and fork with prompt on stdin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-claude-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-claude",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const payload = JSON.stringify({ args, stdin });
console.log(JSON.stringify({ type: "assistant", session_id: "c-sess-99", message: { content: [{ type: "text", text: payload }] } }));
console.log(JSON.stringify({ type: "result", session_id: "c-sess-99", result: payload }));`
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
    const parsed = JSON.parse(res.text) as { args: string[]; stdin: string };
    assert.ok(parsed.args.includes("-p") && parsed.args.includes("--resume") && parsed.args.includes("--fork-session") && parsed.args.includes("--output-format"));
    assert.ok(!parsed.args.includes("hello"), "prompt must be passed on stdin, not argv");
    assert.equal(parsed.stdin, "hello");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: CodexCliDriver degrades fork to fresh with summary, reads prompt from stdin via '-', and parses JSONL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-codex-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-codex",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
console.log(JSON.stringify({ type: "thread.started", thread_id: "codex-t-1" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ args, stdin }) } }));`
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
    const forkPayload = JSON.parse(forkRes.text) as { args: string[]; stdin: string };
    assert.equal(forkPayload.args[forkPayload.args.length - 1], "-");
    assert.ok(!forkPayload.args.some((a) => a.includes("Summary from prior step")), "prompt must not be in argv");
    assert.match(forkPayload.stdin, /Summary from prior step/);
    assert.match(forkPayload.stdin, /audit it/);

    const resumeRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "s3",
      stepType: "agent",
      prompt: "continue",
      sessionMode: "resume",
      sessionId: "codex-t-1",
    });
    const resumePayload = JSON.parse(resumeRes.text) as { args: string[]; stdin: string };
    assert.equal(
      resumePayload.args.join("|"),
      'exec|--json|-s|workspace-write|-c|approval_policy="never"|resume|codex-t-1|-'
    );
    assert.equal(resumePayload.stdin, "continue");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: PiCliDriver supports none/readonly/write, stdin prompt, real pi --mode json NDJSON, --session, --fork, and timeout abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-pi-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-pi",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
console.log(JSON.stringify({ type: "session", version: 3, id: "pi-sess-42", timestamp: "2026-12-07T00:00:00Z" }));
console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "PARTIAL" } }));
const msg = { role: "assistant", content: [{ type: "text", text: JSON.stringify({ args, stdin }) }] };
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
    const nonePayload = JSON.parse(noneRes.text) as { args: string[]; stdin: string };
    assert.ok(nonePayload.args.includes("--no-tools"));
    assert.ok(!nonePayload.args.includes("--thinking"));
    assert.equal(nonePayload.args[nonePayload.args.length - 1], "-p");
    assert.ok(!nonePayload.args.includes("merge"), "prompt must be passed on stdin, not argv");
    assert.equal(nonePayload.stdin, "merge");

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
    const roPayload = JSON.parse(roRes.text) as { args: string[]; stdin: string };
    assert.equal(roPayload.args[roPayload.args.indexOf("--tools") + 1], "read,bash,grep,find,ls");
    assert.equal(roPayload.args[roPayload.args.indexOf("--fork") + 1], "pi-10");
    assert.equal(roPayload.args[roPayload.args.length - 1], "-p");
    assert.match(roPayload.stdin, /READ-ONLY CONSTRAINT/);
    assert.match(roPayload.stdin, /check/);
    assert.ok(!roPayload.args.includes("--thinking"));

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
    const writePayload = JSON.parse(writeRes.text) as { args: string[]; stdin: string };
    assert.equal(writePayload.args[writePayload.args.indexOf("--session") + 1], "pi-sess-42");
    assert.ok(writePayload.args.includes("--thinking"));
    assert.equal(writePayload.args[writePayload.args.length - 1], "-p");
    assert.equal(writePayload.stdin, "edit");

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

test("providers-cli: AntigravityCliDriver passes prompt via stdin (no -p argv), access modes, resume, fork degrade, and stream-json parsing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-agy-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-agy",
      `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
console.log(JSON.stringify({ conversation_id: "agy-conv-7", event: "init" }));
console.log(JSON.stringify({ result: { conversation_id: "agy-conv-7", status: "SUCCESS", response: JSON.stringify({ args, stdin }) } }));`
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
    const roPayload = JSON.parse(roRes.text) as { args: string[]; stdin: string };
    assert.equal(roPayload.args[0], "--output-format");
    assert.equal(roPayload.args[1], "stream-json");
    assert.ok(!roPayload.args.includes("--mode"), "readonly must not pass --mode plan");
    assert.ok(!roPayload.args.includes("-p"), "prompt must be passed via stdin rather than -p argv");
    assert.equal(
      roPayload.args[roPayload.args.indexOf("--settings") + 1],
      JSON.stringify({ permissions: { allow: ["read_file", "command"], deny: ["write_file", "edit_file"] } })
    );
    assert.match(roPayload.stdin, /READ-ONLY CONSTRAINT/);
    assert.match(roPayload.stdin, /audit repo/);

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
    const resumePayload = JSON.parse(resumeRes.text) as { args: string[]; stdin: string };
    assert.equal(resumePayload.args[resumePayload.args.indexOf("--resume") + 1], "agy-conv-7");
    assert.equal(resumePayload.args[resumePayload.args.indexOf("--mode") + 1], "auto");
    assert.ok(!resumePayload.args.includes("-p"));
    assert.equal(resumePayload.stdin, "follow up");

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
    const forkPayload = JSON.parse(forkRes.text) as { args: string[]; stdin: string };
    assert.ok(!forkPayload.args.includes("--resume"));
    assert.ok(!forkPayload.args.includes("--mode"), "none must not pass --mode plan");
    assert.ok(!forkPayload.args.includes("-p"));
    assert.equal(
      forkPayload.args[forkPayload.args.indexOf("--settings") + 1],
      JSON.stringify({ permissions: { deny: ["read_file", "write_file", "edit_file", "command"] } })
    );
    assert.match(forkPayload.stdin, /NO-EDIT CONSTRAINT/);
    assert.match(forkPayload.stdin, /Prior findings/);
    assert.match(forkPayload.stdin, /forked audit/);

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
