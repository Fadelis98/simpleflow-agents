import type { ApiProviderConfig } from "../contracts/index.js";
import {
  emitAssistantStream,
  extractJsonFromText,
  postJsonFetch,
  resolveApiKey,
  type FetchLike,
} from "./base.js";
import type {
  DriverCapabilities,
  DriverInvokeRequest,
  DriverInvokeResult,
  ProviderDriver,
} from "./types.js";

export class OpenAiApiDriver implements ProviderDriver {
  readonly kind = "openai";
  readonly capabilities: DriverCapabilities = {
    tier: "api",
    supportsResume: false,
    supportsFork: false,
    supportsStreaming: false,
    supportedAccess: ["none", "readonly", "write"],
  };

  constructor(
    readonly id: string,
    private readonly config: ApiProviderConfig,
    private readonly fetchImpl?: FetchLike
  ) {}

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const start = Date.now();
    const baseUrl = (this.config.baseUrl ?? process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
    const apiKey = this.config.apiKeyEnv
      ? resolveApiKey(this.config.apiKeyEnv, [], this.id)
      : resolveApiKey(undefined, ["OPENAI_API_KEY"], this.id);

    const messages: Array<{ role: string; content: string }> = [];
    if (req.systemPrompt) {
      messages.push({ role: "system", content: req.systemPrompt });
    }
    messages.push({ role: "user", content: req.prompt });

    const payload: Record<string, unknown> = {
      model: req.model ?? this.config.model,
      messages,
    };
    if (this.config.temperature !== undefined) {
      payload.temperature = this.config.temperature;
    }
    if (req.outputSchema) {
      payload.response_format = { type: "json_object" };
    }

    const raw = (await postJsonFetch({
      url: `${baseUrl}/chat/completions`,
      headers: { authorization: `Bearer ${apiKey}` },
      body: payload,
      timeoutMs: req.timeoutMs ?? this.config.timeoutMs,
      signal: req.signal,
      fetchImpl: this.fetchImpl,
      providerLabel: `OpenAI-compatible(${this.id})`,
    })) as Record<string, unknown>;

    const choices = Array.isArray(raw.choices) ? raw.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    const text = typeof msg?.content === "string" ? msg.content.trim() : "";

    emitAssistantStream(req.onStream, text);

    return {
      providerId: req.providerId,
      text,
      data: req.outputSchema ? extractJsonFromText(text) : undefined,
      noop: req.stepType === "probe" ? text.trimStart().startsWith("NO_OP") : undefined,
      durationMs: Date.now() - start,
      rawEvents: [raw],
    };
  }
}
