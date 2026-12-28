import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("providers-cli-stdin: all 4 CLI drivers deliver >256 KiB prompts via stdin without E2BIG and keep argv compact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-e2big-"));
  try {
    // Construct a 260 KiB prompt (> 2x Linux 128 KiB MAX_ARG_STRLEN) with multi-byte UTF-8
    const chunk = "## Audit Segment — 验证超长上下文不触发 spawn E2BIG\n" + "A".repeat(4096) + "\n";
    const hugePrompt = `HEADER_MARKER\n${chunk.repeat(64)}FOOTER_MARKER`;
    const promptBytes = Buffer.byteLength(hugePrompt, "utf8");
    assert.ok(promptBytes > 250 * 1024, `expected >250 KiB prompt, got ${promptBytes} bytes`);
    const expectedSha = createHash("sha256").update(hugePrompt, "utf8").digest("hex");

    const claudeBin = createFakeCli(
      dir,
      "big-claude",
      `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const summary = JSON.stringify({
  maxArgLen: Math.max(0, ...args.map((a) => Buffer.byteLength(a, "utf8"))),
  stdinBytes: Buffer.byteLength(stdin, "utf8"),
  sha256: createHash("sha256").update(stdin, "utf8").digest("hex"),
  hasHeader: stdin.includes("HEADER_MARKER"),
  hasFooter: stdin.includes("FOOTER_MARKER"),
  args,
});
console.log(JSON.stringify({ type: "result", session_id: "c-big-1", result: summary }));`
    );

    const codexBin = createFakeCli(
      dir,
      "big-codex",
      `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const summary = JSON.stringify({
  maxArgLen: Math.max(0, ...args.map((a) => Buffer.byteLength(a, "utf8"))),
  stdinBytes: Buffer.byteLength(stdin, "utf8"),
  sha256: createHash("sha256").update(stdin, "utf8").digest("hex"),
  hasHeader: stdin.includes("HEADER_MARKER"),
  hasFooter: stdin.includes("FOOTER_MARKER"),
  args,
});
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-big-1" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: summary } }));`
    );

    const piBin = createFakeCli(
      dir,
      "big-pi",
      `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const summary = JSON.stringify({
  maxArgLen: Math.max(0, ...args.map((a) => Buffer.byteLength(a, "utf8"))),
  stdinBytes: Buffer.byteLength(stdin, "utf8"),
  sha256: createHash("sha256").update(stdin, "utf8").digest("hex"),
  hasHeader: stdin.includes("HEADER_MARKER"),
  hasFooter: stdin.includes("FOOTER_MARKER"),
  args,
});
console.log(JSON.stringify({ type: "session", version: 3, id: "p-big-1" }));
console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: summary }] } }));`
    );

    const agyBin = createFakeCli(
      dir,
      "big-agy",
      `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const summary = JSON.stringify({
  maxArgLen: Math.max(0, ...args.map((a) => Buffer.byteLength(a, "utf8"))),
  stdinBytes: Buffer.byteLength(stdin, "utf8"),
  sha256: createHash("sha256").update(stdin, "utf8").digest("hex"),
  hasHeader: stdin.includes("HEADER_MARKER"),
  hasFooter: stdin.includes("FOOTER_MARKER"),
  args,
});
console.log(JSON.stringify({ event: "init", conversation_id: "a-big-1" }));
console.log(JSON.stringify({ event: "result", result: { conversation_id: "a-big-1", status: "SUCCESS", response: summary } }));`
    );

    const dshBin = createFakeCli(
      dir,
      "big-dsh",
      `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const summary = JSON.stringify({
  maxArgLen: Math.max(0, ...args.map((a) => Buffer.byteLength(a, "utf8"))),
  stdinBytes: Buffer.byteLength(stdin, "utf8"),
  sha256: createHash("sha256").update(stdin, "utf8").digest("hex"),
  hasHeader: stdin.includes("HEADER_MARKER"),
  hasFooter: stdin.includes("FOOTER_MARKER"),
  args,
});
console.log(JSON.stringify({ type: "session", sessionId: "d-big-1" }));
console.log(JSON.stringify({ type: "final", sessionId: "d-big-1", reason: { kind: "completed" }, text: summary }));`
    );

    const qwenBin = createFakeCli(
      dir,
      "big-qwen",
      `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
const summary = JSON.stringify({
  maxArgLen: Math.max(0, ...args.map((a) => Buffer.byteLength(a, "utf8"))),
  stdinBytes: Buffer.byteLength(stdin, "utf8"),
  sha256: createHash("sha256").update(stdin, "utf8").digest("hex"),
  hasHeader: stdin.includes("HEADER_MARKER"),
  hasFooter: stdin.includes("FOOTER_MARKER"),
  args,
});
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "q-big-1" }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "q-big-1", result: summary }));`
    );

    const cases = [
      {
        label: "claude",
        driver: new ClaudeCliDriver("claude", { bin: claudeBin }),
        access: "none" as const,
        expectExactHash: true,
      },
      {
        label: "codex-fresh",
        driver: new CodexCliDriver("codex", { bin: codexBin }),
        access: "readonly" as const,
        expectExactHash: true,
      },
      {
        label: "codex-resume",
        driver: new CodexCliDriver("codex", { bin: codexBin }),
        access: "readonly" as const,
        sessionMode: "resume" as const,
        sessionId: "t-prev-1",
        expectExactHash: true,
      },
      {
        label: "pi",
        driver: new PiCliDriver("pi", { bin: piBin }),
        access: "none" as const,
        expectExactHash: true,
      },
      {
        label: "antigravity",
        driver: new AntigravityCliDriver("antigravity", { bin: agyBin }),
        access: "write" as const,
        expectExactHash: true,
      },
      {
        label: "dsh",
        driver: new DshCliDriver("dsh", { bin: dshBin }),
        access: "none" as const,
        expectExactHash: true,
      },
      {
        label: "qwen",
        driver: new QwenCliDriver("qwen", { bin: qwenBin }),
        access: "none" as const,
        expectExactHash: true,
      },
    ];

    for (const tc of cases) {
      const res = await tc.driver.invoke({
        providerId: tc.label,
        cwd: dir,
        stepId: `big-${tc.label}`,
        stepType: "synthesize",
        prompt: hugePrompt,
        sessionMode: tc.sessionMode ?? "fresh",
        sessionId: tc.sessionId,
        access: tc.access,
      });
      const parsed = JSON.parse(res.text) as {
        maxArgLen: number;
        stdinBytes: number;
        sha256: string;
        hasHeader: boolean;
        hasFooter: boolean;
        args: string[];
      };
      assert.ok(parsed.maxArgLen < 1024, `${tc.label}: argv item unexpectedly large (${parsed.maxArgLen} bytes)`);
      assert.equal(parsed.stdinBytes, promptBytes, `${tc.label}: stdin byte length mismatch`);
      assert.equal(parsed.hasHeader, true, `${tc.label}: missing HEADER_MARKER in stdin`);
      assert.equal(parsed.hasFooter, true, `${tc.label}: missing FOOTER_MARKER in stdin`);
      if (tc.expectExactHash) {
        assert.equal(parsed.sha256, expectedSha, `${tc.label}: stdin SHA-256 mismatch`);
      }
    }

    // Early-exit child with >256 KiB stdin must NOT throw unhandled EPIPE; it must surface the CLI exit diagnostic cleanly
    const immediateFailBin = createFakeCli(
      dir,
      "immediate-fail",
      `console.error("fatal: invalid auth token");
process.exit(2);`
    );
    const failClaude = new ClaudeCliDriver("claude", { bin: immediateFailBin });
    await assert.rejects(
      () =>
        failClaude.invoke({
          providerId: "claude",
          cwd: dir,
          stepId: "epipe-test",
          stepType: "synthesize",
          prompt: hugePrompt,
          sessionMode: "fresh",
          access: "none",
        }),
      /Claude CLI exited with code 2: fatal: invalid auth token/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
