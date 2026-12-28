import { z } from "zod";

export const CliProviderKindSchema = z.enum(["claude", "codex", "pi", "antigravity", "dsh", "qwen", "mock"]);

export const CliProviderConfigSchema = z.object({
  tier: z.literal("cli").default("cli"),
  kind: CliProviderKindSchema,
  bin: z.string().optional(),
  model: z.string().optional(),
  extraArgs: z.array(z.string()).default([]),
  writeArgs: z.array(z.string()).default([]),
  timeoutMs: z.number().int().nonnegative().default(0),
  idleTimeoutMs: z.number().int().nonnegative().default(1_800_000),
  simulateForkDegrade: z.boolean().default(false),
});

export const ProviderConfigSchema = CliProviderConfigSchema;

export const SimpleFlowConfigSchema = z
  .object({
    defaultCodingProvider: z.string().default("mock"),
    defaultDecisionProvider: z.string().optional(),
    providers: z.record(z.string(), ProviderConfigSchema).default({}),
  })
  .transform((cfg) => ({
    defaultCodingProvider: cfg.defaultCodingProvider,
    defaultDecisionProvider: cfg.defaultDecisionProvider ?? cfg.defaultCodingProvider,
    providers: cfg.providers,
  }));

export type CliProviderKind = z.infer<typeof CliProviderKindSchema>;
export type CliProviderConfig = z.infer<typeof CliProviderConfigSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type SimpleFlowConfig = z.infer<typeof SimpleFlowConfigSchema>;
