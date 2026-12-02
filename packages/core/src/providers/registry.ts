import type { ProviderConfig, SimpleFlowConfig } from "../contracts/index.js";
import { AnthropicApiDriver } from "./anthropic.js";
import type { FetchLike } from "./base.js";
import { ClaudeCliDriver } from "./claude.js";
import { CodexCliDriver } from "./codex.js";
import { GeminiApiDriver } from "./gemini.js";
import { MockCliDriver } from "./mock.js";
import { OpenAiApiDriver } from "./openai.js";
import { PiCliDriver } from "./pi.js";
import type { ProviderDriver } from "./types.js";

function instantiateFromConfig(id: string, cfg: ProviderConfig, fetchImpl?: FetchLike): ProviderDriver {
  if (cfg.tier === "cli") {
    switch (cfg.kind) {
      case "mock":
        return new MockCliDriver(id, cfg);
      case "claude":
        return new ClaudeCliDriver(id, cfg);
      case "codex":
        return new CodexCliDriver(id, cfg);
      case "pi":
        return new PiCliDriver(id, cfg);
    }
  }
  switch (cfg.kind) {
    case "openai":
      return new OpenAiApiDriver(id, cfg, fetchImpl);
    case "anthropic":
      return new AnthropicApiDriver(id, cfg, fetchImpl);
    case "gemini":
      return new GeminiApiDriver(id, cfg, fetchImpl);
  }
}

export function buildDefaultProviderConfigs(): Record<string, ProviderConfig> {
  return {
    mock: { tier: "cli", kind: "mock", extraArgs: [], writeArgs: [], timeoutMs: 60_000, idleTimeoutMs: 60_000, simulateForkDegrade: false },
    "mock-architect": { tier: "cli", kind: "mock", extraArgs: [], writeArgs: [], timeoutMs: 60_000, idleTimeoutMs: 60_000, simulateForkDegrade: false },
    "mock-reviewer": { tier: "cli", kind: "mock", extraArgs: [], writeArgs: [], timeoutMs: 60_000, idleTimeoutMs: 60_000, simulateForkDegrade: false },
    "mock-synth": { tier: "cli", kind: "mock", extraArgs: [], writeArgs: [], timeoutMs: 60_000, idleTimeoutMs: 60_000, simulateForkDegrade: false },
    claude: { tier: "cli", kind: "claude", extraArgs: [], writeArgs: [], timeoutMs: 0, idleTimeoutMs: 1_800_000, simulateForkDegrade: false },
    codex: { tier: "cli", kind: "codex", extraArgs: [], writeArgs: [], timeoutMs: 0, idleTimeoutMs: 1_800_000, simulateForkDegrade: true },
    pi: { tier: "cli", kind: "pi", extraArgs: [], writeArgs: [], timeoutMs: 0, idleTimeoutMs: 1_800_000, simulateForkDegrade: false },
    openai: {
      tier: "api",
      kind: "openai",
      baseUrl: process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1",
      apiKeyEnv: "OPENAI_API_KEY",
      model: "gpt-4.1-mini",
      timeoutMs: 60_000,
    },
    deepseek: {
      tier: "api",
      kind: "openai",
      baseUrl: process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com/v1",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      model: "deepseek-chat",
      timeoutMs: 60_000,
    },
    anthropic: {
      tier: "api",
      kind: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      model: "claude-sonnet-4-20250514",
      timeoutMs: 60_000,
    },
    gemini: {
      tier: "api",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      apiKeyEnv: "GEMINI_API_KEY",
      model: "gemini-2.5-flash",
      timeoutMs: 60_000,
    },
  };
}

export class ProviderRegistry {
  private readonly drivers = new Map<string, ProviderDriver>();

  constructor(config?: Partial<SimpleFlowConfig>, fetchImpl?: FetchLike) {
    const merged: Record<string, ProviderConfig> = {
      ...buildDefaultProviderConfigs(),
      ...(config?.providers ?? {}),
    };
    for (const [id, cfg] of Object.entries(merged)) {
      this.drivers.set(id, instantiateFromConfig(id, cfg, fetchImpl));
    }
  }

  register(driver: ProviderDriver): void {
    this.drivers.set(driver.id, driver);
  }

  has(id: string): boolean {
    return this.drivers.has(id);
  }

  get(id: string): ProviderDriver {
    const driver = this.drivers.get(id);
    if (!driver) {
      const known = [...this.drivers.keys()].sort().join(", ");
      throw new Error(`Unknown provider '${id}'. Registered providers: [${known}].`);
    }
    return driver;
  }

  list(): Array<{ id: string; kind: string; capabilities: ProviderDriver["capabilities"] }> {
    return [...this.drivers.values()].map((d) => ({
      id: d.id,
      kind: d.kind,
      capabilities: d.capabilities,
    }));
  }
}
