import { z } from "zod";
import { SynthesizeResultSchema, type OutputSchemaRef } from "../contracts/index.js";
import { extractJsonFromText, type MockStepBehavior, type ProviderRegistry } from "../providers/index.js";

function validateAgainstRef(candidate: unknown, schemaRef: OutputSchemaRef): { ok: true; data: unknown } | { ok: false; reason: string } {
  if (schemaRef === "SynthesizeResult") {
    const parsed = SynthesizeResultSchema.safeParse(candidate);
    if (!parsed.success) {
      return { ok: false, reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    }
    return { ok: true, data: parsed.data };
  }

  if (schemaRef === "JsonObject") {
    const parsed = z.record(z.string(), z.unknown()).safeParse(candidate);
    if (!parsed.success) {
      return { ok: false, reason: "Expected a JSON object." };
    }
    return { ok: true, data: parsed.data };
  }

  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return { ok: false, reason: "Expected a JSON object matching json_schema." };
  }
  const obj = candidate as Record<string, unknown>;
  for (const key of schemaRef.required ?? []) {
    if (!(key in obj)) {
      return { ok: false, reason: `Missing required property '${key}'.` };
    }
  }
  return { ok: true, data: obj };
}

export async function extractStructuredOutput(opts: {
  rawText: string;
  preParsed?: unknown;
  schemaRef: OutputSchemaRef;
  registry: ProviderRegistry;
  decisionProviderId: string;
  cwd: string;
  stepId: string;
  mockScript?: Record<string, MockStepBehavior>;
}): Promise<unknown> {
  const initialCandidate = opts.preParsed ?? extractJsonFromText(opts.rawText);
  if (initialCandidate !== undefined) {
    const checked = validateAgainstRef(initialCandidate, opts.schemaRef);
    if (checked.ok) return checked.data;
  }

  const fallbackDriver = opts.registry.get(opts.decisionProviderId);
  const extractionPrompt = [
    "Extract and normalize the following step output into strict JSON.",
    `Target schema: ${typeof opts.schemaRef === "string" ? opts.schemaRef : JSON.stringify(opts.schemaRef)}`,
    "Raw output:",
    opts.rawText,
  ].join("\n\n");

  const fallbackAccess =
    fallbackDriver.capabilities.supportedAccess &&
    !fallbackDriver.capabilities.supportedAccess.includes("none")
      ? "readonly"
      : "none";

  const res = await fallbackDriver.invoke({
    providerId: opts.decisionProviderId,
    cwd: opts.cwd,
    stepId: `${opts.stepId}__extract`,
    stepType: opts.schemaRef === "SynthesizeResult" ? "synthesize" : "agent",
    prompt: extractionPrompt,
    sessionMode: "fresh",
    access: fallbackAccess,
    readonly: true,
    outputSchema: opts.schemaRef,
    mockScript: opts.mockScript,
  });

  const candidate = res.data ?? extractJsonFromText(res.text);
  const checked = validateAgainstRef(candidate, opts.schemaRef);
  if (!checked.ok) {
    throw new Error(
      `Failed to extract valid structured output for step '${opts.stepId}': ${checked.reason}`
    );
  }
  return checked.data;
}
