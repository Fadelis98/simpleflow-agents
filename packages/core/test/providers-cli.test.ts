import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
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

test("providers-cli: MockCliDriver supports resume, fork degradation, and probe NO_OP", async () => {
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

  const p = await driver.invoke({
    providerId: "mock",
    cwd: process.cwd(),
    stepId: "probe",
    stepType: "probe",
    prompt: "Challenge",
    sessionMode: "resume",
    sessionId: r1.sessionId,
    allowNoop: true,
  });
  assert.equal(p.noop, true);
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
    assert.match(resumeRes.text, /exec\|--json\|-s\|workspace-write\|resume\|codex-t-1\|continue/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("providers-cli: PiCliDriver supports --session, --fork, and timeout abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-pi-"));
  try {
    const bin = createFakeCli(
      dir,
      "fake-pi",
      `const args = process.argv.slice(2);
console.log(JSON.stringify({ sessionId: "pi-42", text: "PI:" + args.join(" ") }));`
    );
    const driver = new PiCliDriver("pi", { bin });
    const res = await driver.invoke({
      providerId: "pi",
      cwd: dir,
      stepId: "p1",
      stepType: "agent",
      prompt: "check",
      sessionMode: "fork",
      sessionId: "pi-10",
    });
    assert.equal(res.sessionId, "pi-42");
    assert.match(res.text, /--mode json --fork pi-10 -p check/);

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
