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

export class GeminiApiDriver implements ProviderDriver {
  readonly kind = "gemini";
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
    const baseUrl = (this.config.baseUrl ?? "https://generativelanguage.googleapis.com").replace(/\/$/, "");
    const apiKey = resolveApiKey(this.config.apiKeyEnv, ["GEMINI_API_KEY"], this.id);
    const model = req.model ?? this.config.model;

    const payload: Record<string, unknown> = {
      contents: [{ role: "user", parts: [{ text: req.prompt }] }],
    };
    if (req.systemPrompt) {
      payload.systemInstruction = { parts: [{ text: req.systemPrompt }] };
    }

    const genConfig: Record<string, unknown> = {};
    if (this.config.temperature !== undefined) {
      genConfig.temperature = this.config.temperature;
    }
    if (req.outputSchema) {
      genConfig.responseMimeType = "application/json";
    }
    if (Object.keys(genConfig).length > 0) {
      payload.generationConfig = genConfig;
    }

    const raw = (await postJsonFetch({
      url: `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: { "x-goog-api-key": apiKey },
      body: payload,
      timeoutMs: req.timeoutMs ?? this.config.timeoutMs,
      signal: req.signal,
      fetchImpl: this.fetchImpl,
      providerLabel: `Gemini(${this.id})`,
    })) as Record<string, unknown>;

    const candidates = Array.isArray(raw.candidates) ? raw.candidates : [];
    const first = candidates[0] as Record<string, unknown> | undefined;
    const content = first?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const text = parts
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object" && typeof (p as Record<string, unknown>).text === "string"))
      .map((p) => p.text as string)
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
