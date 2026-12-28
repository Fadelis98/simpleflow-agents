import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AntigravityCliDriver,
  ClaudeCliDriver,
  CodexCliDriver,
  DshCliDriver,
  PiCliDriver,
  QwenCliDriver,
} from "../src/providers/index.js";

function createFakeCli(dir: string, name: string, scriptBody: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("providers-cli: all 4 CLI drivers surface structured stdout errors ahead of stderr startup noise and use stderr tail on fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-exit-diag-"));
  try {
    // 1. Codex: startup warning on stderr must NOT mask turn.failed 429 error on stdout
    const codex429Bin = createFakeCli(
      dir,
      "codex-429",
      `console.error("Reading additional input from stdin...\\nWARNING: This thread is configured to ask a human for approval...");
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-429" }));
console.log(JSON.stringify({ type: "error", message: "Reconnecting... 1/5 (429 Too Many Requests)" }));
console.log(JSON.stringify({ type: "turn.failed", error: { message: "exceeded retry limit, last status: 429 Too Many Requests" } }));
process.exit(1);`
    );
    const codex429Driver = new CodexCliDriver("codex", { bin: codex429Bin });
    await assert.rejects(
      () =>
        codex429Driver.invoke({
          providerId: "codex",
          cwd: dir,
          stepId: "x429",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(
          err.message,
          /^Codex CLI exited with code 1: exceeded retry limit, last status: 429 Too Many Requests/
        );
        return true;
      }
    );

    // Codex: type === "error" without turn.failed (e.g. 403 insufficient balance) + duplicate stderr suppressed
    const codex403Bin = createFakeCli(
      dir,
      "codex-403",
      `console.error("403 Forbidden: insufficient balance");
console.log(JSON.stringify({ type: "error", message: "403 Forbidden: insufficient balance" }));
process.exit(1);`
    );
    const codex403Driver = new CodexCliDriver("codex", { bin: codex403Bin });
    await assert.rejects(
      () =>
        codex403Driver.invoke({
          providerId: "codex",
          cwd: dir,
          stepId: "x403",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "Codex CLI exited with code 1: 403 Forbidden: insufficient balance");
        return true;
      }
    );

    // Codex: payload.type === "task_complete" error
    const codexTaskErrBin = createFakeCli(
      dir,
      "codex-task-err",
      `console.log(JSON.stringify({ payload: { type: "task_complete", error: { message: "upstream timeout" } } }));
process.exit(2);`
    );
    const codexTaskErrDriver = new CodexCliDriver("codex", { bin: codexTaskErrBin });
    await assert.rejects(
      () =>
        codexTaskErrDriver.invoke({
          providerId: "codex",
          cwd: dir,
          stepId: "xtask",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "Codex CLI exited with code 2: upstream timeout");
        return true;
      }
    );

    // 2. Claude: result with is_error === true takes precedence over stderr banner
    const claudeErrBin = createFakeCli(
      dir,
      "claude-err",
      `console.error("claude startup notice");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "c-err-1" }));
console.log(JSON.stringify({ type: "result", is_error: true, result: "Rate limit exceeded", errors: ["429 Too Many Requests"] }));
process.exit(1);`
    );
    const claudeErrDriver = new ClaudeCliDriver("claude", { bin: claudeErrBin });
    await assert.rejects(
      () =>
        claudeErrDriver.invoke({
          providerId: "claude",
          cwd: dir,
          stepId: "cerr",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /^Claude CLI exited with code 1: Rate limit exceeded; 429 Too Many Requests/);
        return true;
      }
    );

    // 3. Antigravity: non-zero exit with structured result status & denied_actions ahead of stderr noise
    const agyErrBin = createFakeCli(
      dir,
      "agy-exit-err",
      `console.error("agy boot warning");
console.log(JSON.stringify({ result: { status: "ERROR", response: "quota exceeded", denied_actions: [{ action: "write_file" }] } }));
process.exit(1);`
    );
    const agyErrDriver = new AntigravityCliDriver("antigravity", { bin: agyErrBin });
    await assert.rejects(
      () =>
        agyErrDriver.invoke({
          providerId: "antigravity",
          cwd: dir,
          stepId: "aerr",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(
          err.message,
          /^Antigravity CLI exited with code 1: status 'ERROR': quota exceeded \(denied actions: \[write_file\]\)/
        );
        return true;
      }
    );

    // 4. Pi: non-zero exit with structured error / errorMessage ahead of stderr noise
    const piErrBin = createFakeCli(
      dir,
      "pi-exit-err",
      `console.error("pi startup info");
console.log(JSON.stringify({ type: "turn_end", errorMessage: "Provider returned 503 Service Unavailable" }));
process.exit(1);`
    );
    const piErrDriver = new PiCliDriver("pi", { bin: piErrBin });
    await assert.rejects(
      () =>
        piErrDriver.invoke({
          providerId: "pi",
          cwd: dir,
          stepId: "perr",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /^Pi CLI exited with code 1: Provider returned 503 Service Unavailable/);
        return true;
      }
    );

    // 5. DSH: non-zero exit with structured final.reason.error ahead of stderr noise
    const dshErrBin = createFakeCli(
      dir,
      "dsh-exit-err",
      `console.error("dsh boot warning");
console.log(JSON.stringify({ type: "session", sessionId: "d-err-1" }));
console.log(JSON.stringify({ type: "final", sessionId: "d-err-1", reason: { kind: "error", error: { code: "MISSING_CREDENTIAL", message: "llm-deepseek: no API key" } }, text: "" }));
process.exit(1);`
    );
    const dshErrDriver = new DshCliDriver("dsh", { bin: dshErrBin });
    await assert.rejects(
      () =>
        dshErrDriver.invoke({
          providerId: "dsh",
          cwd: dir,
          stepId: "derr",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /^DSH CLI exited with code 1: MISSING_CREDENTIAL: llm-deepseek: no API key/);
        return true;
      }
    );

    // 6. Qwen: non-zero exit with structured result is_error + errors array ahead of stderr noise
    const qwenErrBin = createFakeCli(
      dir,
      "qwen-exit-err",
      `console.error("qwen startup notice");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "q-err-1" }));
console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["Main model not found. Run /auth to sign in."], session_id: "q-err-1" }));
process.exit(1);`
    );
    const qwenErrDriver = new QwenCliDriver("qwen", { bin: qwenErrBin });
    await assert.rejects(
      () =>
        qwenErrDriver.invoke({
          providerId: "qwen",
          cwd: dir,
          stepId: "qerr",
          stepType: "agent",
          prompt: "audit",
          sessionMode: "fresh",
          access: "readonly",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /^Qwen CLI exited with code 1: Main model not found\. Run \/auth to sign in\./);
        return true;
      }
    );

    // 7. Fallback with no structured stdout error uses TAIL of stderr (not truncated startup head)
    const longStderrBin = createFakeCli(
      dir,
      "long-stderr",
      `console.error("STARTUP_BANNER_HEAD\\n" + "x".repeat(2500) + "\\nFATAL_TAIL_CAUSE: invalid credentials");
process.exit(1);`
    );
    for (const [label, driver] of [
      ["Codex", new CodexCliDriver("codex", { bin: longStderrBin })],
      ["Claude", new ClaudeCliDriver("claude", { bin: longStderrBin })],
      ["Antigravity", new AntigravityCliDriver("antigravity", { bin: longStderrBin })],
      ["Pi", new PiCliDriver("pi", { bin: longStderrBin })],
      ["DSH", new DshCliDriver("dsh", { bin: longStderrBin })],
      ["Qwen", new QwenCliDriver("qwen", { bin: longStderrBin })],
    ] as const) {
      await assert.rejects(
        () =>
          driver.invoke({
            providerId: label.toLowerCase(),
            cwd: dir,
            stepId: `tail-${label}`,
            stepType: "agent",
            prompt: "audit",
            sessionMode: "fresh",
            access: "readonly",
          }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, new RegExp(`^${label} CLI exited with code 1: …`));
          assert.match(err.message, /FATAL_TAIL_CAUSE: invalid credentials$/);
          assert.ok(!err.message.includes("STARTUP_BANNER_HEAD"), "must keep stderr tail rather than startup head");
          return true;
        }
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
