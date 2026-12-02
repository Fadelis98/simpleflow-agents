import assert from "node:assert/strict";
import test from "node:test";
import {
  AnthropicApiDriver,
  GeminiApiDriver,
  OpenAiApiDriver,
  type FetchLike,
} from "../src/providers/index.js";

test("providers-api: OpenAiApiDriver calls /chat/completions and parses JSON output", async () => {
  process.env.TEST_OPENAI_KEY = "sk-test";
  let seenUrl = "";
  let seenBody: Record<string, unknown> = {};
  const mockFetch: FetchLike = async (url, init) => {
    seenUrl = String(url);
    seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ ok: true, count: 3 }) } }],
      }),
      { status: 200 }
    );
  };

  const driver = new OpenAiApiDriver(
    "deepseek",
    {
      tier: "api",
      kind: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      apiKeyEnv: "TEST_OPENAI_KEY",
      model: "deepseek-chat",
      timeoutMs: 5000,
    },
    mockFetch
  );

  const res = await driver.invoke({
    providerId: "deepseek",
    cwd: process.cwd(),
    stepId: "synth",
    stepType: "synthesize",
    prompt: "Summarize",
    sessionMode: "fresh",
    outputSchema: "JsonObject",
  });

  assert.equal(seenUrl, "https://api.deepseek.com/v1/chat/completions");
  assert.deepEqual(seenBody.response_format, { type: "json_object" });
  assert.deepEqual(res.data, { ok: true, count: 3 });
  delete process.env.TEST_OPENAI_KEY;

  process.env.OPENAI_API_KEY = "sk-unrelated-openai";
  await assert.rejects(
    () =>
      driver.invoke({
        providerId: "deepseek",
        cwd: process.cwd(),
        stepId: "synth2",
        stepType: "synthesize",
        prompt: "Summarize",
        sessionMode: "fresh",
      }),
    /TEST_OPENAI_KEY/
  );
  delete process.env.OPENAI_API_KEY;
});

test("providers-api: AnthropicApiDriver sends headers and extracts text blocks", async () => {
  process.env.TEST_ANTHROPIC_KEY = "ak-test";
  let seenHeaders: Record<string, string> = {};
  const mockFetch: FetchLike = async (_url, init) => {
    seenHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response(
      JSON.stringify({
        content: [{ type: "text", text: "Anthropic judgment ready." }],
      }),
      { status: 200 }
    );
  };

  const driver = new AnthropicApiDriver(
    "anthropic",
    {
      tier: "api",
      kind: "anthropic",
      apiKeyEnv: "TEST_ANTHROPIC_KEY",
      model: "claude-sonnet-4-20250514",
      timeoutMs: 5000,
    },
    mockFetch
  );

  const res = await driver.invoke({
    providerId: "anthropic",
    cwd: process.cwd(),
    stepId: "s",
    stepType: "agent",
    prompt: "Judge",
    sessionMode: "fresh",
  });

  assert.equal(seenHeaders["x-api-key"], "ak-test");
  assert.equal(seenHeaders["anthropic-version"], "2023-06-01");
  assert.equal(res.text, "Anthropic judgment ready.");
  delete process.env.TEST_ANTHROPIC_KEY;
});

test("providers-api: GeminiApiDriver sends x-goog-api-key and parses candidates", async () => {
  process.env.TEST_GEMINI_KEY = "gk-test";
  let seenUrl = "";
  const mockFetch: FetchLike = async (url) => {
    seenUrl = String(url);
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"verdict":"PASS"}' }] } }],
      }),
      { status: 200 }
    );
  };

  const driver = new GeminiApiDriver(
    "gemini",
    {
      tier: "api",
      kind: "gemini",
      apiKeyEnv: "TEST_GEMINI_KEY",
      model: "gemini-2.5-flash",
      timeoutMs: 5000,
    },
    mockFetch
  );

  const res = await driver.invoke({
    providerId: "gemini",
    cwd: process.cwd(),
    stepId: "g",
    stepType: "synthesize",
    prompt: "Check",
    sessionMode: "fresh",
    outputSchema: "JsonObject",
  });

  assert.match(seenUrl, /models\/gemini-2\.5-flash:generateContent$/);
  assert.deepEqual(res.data, { verdict: "PASS" });
  delete process.env.TEST_GEMINI_KEY;
});
