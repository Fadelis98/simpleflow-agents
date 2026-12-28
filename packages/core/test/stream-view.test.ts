import assert from "node:assert/strict";
import test from "node:test";
import {
  LineStreamNormalizer,
  normalizeRunEventsForStep,
  parseStreamLine,
  type RunEvent,
} from "../src/contracts/index.js";

test("stream-view: normalizes Claude NDJSON tool_use, Bash cmd, thinking, and text", () => {
  const toolLine = JSON.stringify({
    type: "assistant",
    message: {
      content: [
        { type: "thinking", thinking: "Inspecting runner boundaries" },
        { type: "tool_use", id: "t1", name: "Read", input: { file_path: "packages/core/src/engine/runner.ts" } },
        { type: "tool_use", id: "t2", name: "Bash", input: { command: "pnpm test" } },
        { type: "text", text: "Found 2 issues." },
      ],
    },
  });

  const entries = parseStreamLine(toolLine, "stdout");
  assert.equal(entries.length, 4);
  assert.equal(entries[0]?.kind, "thinking");
  assert.match(entries[0]?.label ?? "", /Inspecting runner/);
  assert.equal(entries[1]?.kind, "tool");
  assert.match(entries[1]?.label ?? "", /Read packages\/core\/src\/engine\/runner\.ts/);
  assert.equal(entries[2]?.kind, "cmd");
  assert.match(entries[2]?.label ?? "", /pnpm test/);
  assert.equal(entries[3]?.kind, "assistant");
  assert.equal(entries[3]?.label, "Found 2 issues.");
});

test("stream-view: correlates Codex item.started/completed, frames partial chunks, and deduplicates final assistant", () => {
  const startedLine =
    JSON.stringify({
      type: "item.started",
      item: { id: "cmd_1", type: "command_execution", command: "git diff --stat" },
    }) + "\n";
  const completedLine =
    JSON.stringify({
      type: "item.completed",
      item: {
        id: "cmd_1",
        type: "command_execution",
        command: "git diff --stat",
        exit_code: 0,
        aggregated_output: "2 files changed",
      },
    }) + "\n";
  const agentMsg =
    JSON.stringify({
      type: "item.completed",
      item: { id: "msg_1", type: "agent_message", text: "All checks passed." },
    }) + "\n";

  const splitAt = Math.floor(startedLine.length / 2);
  const ts = new Date().toISOString();
  const events: RunEvent[] = [
    { type: "step.started", ts, runId: "r1", stepId: "rev", stepType: "agent", iteration: 1 },
    { type: "step.stream", ts, runId: "r1", stepId: "rev", stream: "stdout", chunk: startedLine.slice(0, splitAt) },
    { type: "step.stream", ts, runId: "r1", stepId: "rev", stream: "stdout", chunk: startedLine.slice(splitAt) + completedLine },
    { type: "step.stream", ts, runId: "r1", stepId: "rev", stream: "stdout", chunk: agentMsg },
    // Redundant assistant emit after structured agent_message should be suppressed
    { type: "step.stream", ts, runId: "r1", stepId: "rev", stream: "assistant", chunk: "All checks passed." },
    { type: "step.completed", ts, runId: "r1", stepId: "rev", iteration: 1, durationMs: 1200 },
    // Attempt 2
    { type: "step.started", ts, runId: "r1", stepId: "rev", stepType: "agent", iteration: 2 },
    {
      type: "step.stream",
      ts,
      runId: "r1",
      stepId: "rev",
      stream: "stdout",
      chunk: JSON.stringify({ type: "item.completed", item: { id: "r_2", type: "reasoning", text: "Round 2 check" } }) + "\n",
    },
  ];

  const attempt1 = normalizeRunEventsForStep(events, "rev", 1);
  assert.deepEqual(attempt1.attempts, [1, 2]);
  assert.equal(attempt1.activeAttempt, 1);
  assert.equal(attempt1.entries.length, 2, "item.started and item.completed with same id should merge, and duplicate assistant suppressed");
  assert.equal(attempt1.entries[0]?.kind, "cmd");
  assert.match(attempt1.entries[0]?.label ?? "", /exit 0/);
  assert.equal(attempt1.entries[1]?.kind, "assistant");

  const latest = normalizeRunEventsForStep(events, "rev");
  assert.equal(latest.activeAttempt, 2);
  assert.equal(latest.entries.length, 1);
  assert.equal(latest.entries[0]?.kind, "thinking");

  // Direct LineStreamNormalizer check
  const n = new LineStreamNormalizer();
  assert.equal(n.push("s", "stdout", '{"type":"thread.started",').length, 0);
  const done = n.push("s", "stdout", '"thread_id":"thr-abc123456789"}\n');
  assert.equal(done.length, 1);
  assert.equal(done[0]?.kind, "info");
});

test("stream-view: normalizes DSH NDJSON session, thinking, tool_call, tool_result errors, text, final, and error", () => {
  const sessionEntries = parseStreamLine(
    JSON.stringify({ type: "session", sessionId: "session-abc123456789", cwd: "/repo" }),
    "stdout"
  );
  assert.equal(sessionEntries[0]?.kind, "info");
  assert.match(sessionEntries[0]?.label ?? "", /session-abc12345/);

  const thinkingEntries = parseStreamLine(JSON.stringify({ type: "thinking", text: "Checking diff" }), "stdout");
  assert.equal(thinkingEntries[0]?.kind, "thinking");

  const bashCall = parseStreamLine(
    JSON.stringify({ type: "tool_call", callId: "c1", tool: "bash", input: { command: "git status" } }),
    "stdout"
  );
  assert.equal(bashCall[0]?.kind, "cmd");
  assert.equal(bashCall[0]?.id, "c1");
  assert.match(bashCall[0]?.label ?? "", /git status/);

  assert.equal(
    parseStreamLine(JSON.stringify({ type: "tool_result", callId: "c1", status: "completed", result: "ok" }), "stdout")
      .length,
    0
  );
  const toolErr = parseStreamLine(
    JSON.stringify({ type: "tool_result", callId: "c2", status: "error", error: { code: "DENIED", reason: "read-only" } }),
    "stdout"
  );
  assert.equal(toolErr[0]?.kind, "stderr");
  assert.match(toolErr[0]?.label ?? "", /read-only/);

  const finalErr = parseStreamLine(
    JSON.stringify({ type: "final", sessionId: "session-abc", reason: { kind: "error", error: { message: "bad key" } }, text: "" }),
    "stdout"
  );
  assert.equal(finalErr[0]?.kind, "stderr");
  assert.match(finalErr[0]?.label ?? "", /bad key/);

  const finalOk = parseStreamLine(
    JSON.stringify({ type: "final", sessionId: "session-abc", reason: { kind: "completed" }, text: "Done." }),
    "stdout"
  );
  assert.equal(finalOk[0]?.kind, "assistant");
  assert.equal(finalOk[0]?.label, "Done.");

  assert.equal(parseStreamLine(JSON.stringify({ type: "status", phase: "turn_end", turn: 1 }), "stdout").length, 0);
  const streamErr = parseStreamLine(JSON.stringify({ type: "error", message: "unknown option '--patch'" }), "stdout");
  assert.equal(streamErr[0]?.kind, "stderr");
});

test("stream-view: normalizes Qwen NDJSON system noise suppression and result errors array", () => {
  const initEntries = parseStreamLine(
    JSON.stringify({ type: "system", subtype: "init", model: "Qwen4-Max", tools: ["Read", "Bash"] }),
    "stdout"
  );
  assert.equal(initEntries[0]?.kind, "info");
  assert.match(initEntries[0]?.label ?? "", /model=Qwen4-Max, tools=2/);

  assert.equal(
    parseStreamLine(JSON.stringify({ type: "system", subtype: "artifacts_update", artifacts: [] }), "stdout").length,
    0
  );
  assert.equal(
    parseStreamLine(JSON.stringify({ type: "system", subtype: "hook_diagnostics", diagnostics: [] }), "stdout").length,
    0
  );

  const errResult = parseStreamLine(
    JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      duration_ms: 0,
      is_error: true,
      errors: ["Main model not found. Run /auth to sign in."],
    }),
    "stdout"
  );
  assert.equal(errResult.length, 1);
  assert.equal(errResult[0]?.kind, "stderr");
  assert.match(errResult[0]?.label ?? "", /Main model not found/);
});
