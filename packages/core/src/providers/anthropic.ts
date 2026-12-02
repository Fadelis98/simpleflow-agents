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

export class AnthropicApiDriver implements ProviderDriver {
  readonly kind = "anthropic";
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
    const baseUrl = (this.config.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "");
    const apiKey = resolveApiKey(this.config.apiKeyEnv, ["ANTHROPIC_API_KEY"], this.id);

    const payload: Record<string, unknown> = {
      model: req.model ?? this.config.model,
      max_tokens: 4096,
      messages: [{ role: "user", content: req.prompt }],
    };
    if (req.systemPrompt) {
      payload.system = req.systemPrompt;
    }
    if (this.config.temperature !== undefined) {
      payload.temperature = this.config.temperature;
    }

    const raw = (await postJsonFetch({
      url: `${baseUrl}/v1/messages`,
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: payload,
      timeoutMs: req.timeoutMs ?? this.config.timeoutMs,
      signal: req.signal,
      fetchImpl: this.fetchImpl,
      providerLabel: `Anthropic(${this.id})`,
    })) as Record<string, unknown>;

    const blocks = Array.isArray(raw.content) ? raw.content : [];
    const text = blocks
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("\n")
      .trim();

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
