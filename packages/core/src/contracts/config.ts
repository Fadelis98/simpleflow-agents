import { z } from "zod";

export const CliProviderKindSchema = z.enum(["claude", "codex", "pi", "mock"]);
export const ApiProviderKindSchema = z.enum(["openai", "anthropic", "gemini"]);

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

export const ApiProviderConfigSchema = z.object({
  tier: z.literal("api").default("api"),
  kind: ApiProviderKindSchema,
  baseUrl: z.string().optional(),
  apiKeyEnv: z.string().optional(),
  model: z.string().min(1),
  timeoutMs: z.number().int().positive().default(60_000),
  temperature: z.number().min(0).max(2).optional(),
});

export const ProviderConfigSchema = z.discriminatedUnion("tier", [
  CliProviderConfigSchema,
  ApiProviderConfigSchema,
]);

export const SimpleFlowConfigSchema = z.object({
  defaultCodingProvider: z.string().default("mock"),
  defaultDecisionProvider: z.string().default("mock"),
  providers: z.record(z.string(), ProviderConfigSchema).default({}),
});

export type CliProviderKind = z.infer<typeof CliProviderKindSchema>;
export type ApiProviderKind = z.infer<typeof ApiProviderKindSchema>;
export type CliProviderConfig = z.infer<typeof CliProviderConfigSchema>;
export type ApiProviderConfig = z.infer<typeof ApiProviderConfigSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type SimpleFlowConfig = z.infer<typeof SimpleFlowConfigSchema>;
