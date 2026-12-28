import type { ProviderConfig, SimpleFlowConfig } from "../contracts/index.js";
import { AntigravityCliDriver } from "./antigravity.js";
import { ClaudeCliDriver } from "./claude.js";
import { CodexCliDriver } from "./codex.js";
import { DshCliDriver } from "./dsh.js";
import { MockCliDriver } from "./mock.js";
import { PiCliDriver } from "./pi.js";
import { QwenCliDriver } from "./qwen.js";
import type { ProviderDriver } from "./types.js";

function instantiateFromConfig(id: string, cfg: ProviderConfig): ProviderDriver {
  switch (cfg.kind) {
    case "mock":
      return new MockCliDriver(id, cfg);
    case "claude":
      return new ClaudeCliDriver(id, cfg);
    case "codex":
      return new CodexCliDriver(id, cfg);
    case "pi":
      return new PiCliDriver(id, cfg);
    case "antigravity":
      return new AntigravityCliDriver(id, cfg);
    case "dsh":
      return new DshCliDriver(id, cfg);
    case "qwen":
      return new QwenCliDriver(id, cfg);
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
    antigravity: { tier: "cli", kind: "antigravity", extraArgs: [], writeArgs: [], timeoutMs: 0, idleTimeoutMs: 1_800_000, simulateForkDegrade: true },
    dsh: { tier: "cli", kind: "dsh", extraArgs: [], writeArgs: [], timeoutMs: 0, idleTimeoutMs: 1_800_000, simulateForkDegrade: true },
    qwen: { tier: "cli", kind: "qwen", extraArgs: [], writeArgs: [], timeoutMs: 0, idleTimeoutMs: 1_800_000, simulateForkDegrade: false },
  };
}

export class ProviderRegistry {
  private readonly drivers = new Map<string, ProviderDriver>();

  constructor(config?: Partial<SimpleFlowConfig>) {
    const merged: Record<string, ProviderConfig> = {
      ...buildDefaultProviderConfigs(),
      ...(config?.providers ?? {}),
    };
    for (const [id, cfg] of Object.entries(merged)) {
      this.drivers.set(id, instantiateFromConfig(id, cfg));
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
