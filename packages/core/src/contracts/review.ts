import { z } from "zod";

export const ReviewVerdictSchema = z.enum([
  "PASS",
  "MINOR_FIX",
  "NEEDS_HUMAN_TRADEOFF",
  "MAJOR_REWORK",
]);

export const FindingBucketSchema = z.enum(["actionable", "tradeoff", "scope_risk"]);
export const FindingSeveritySchema = z.enum(["blocker", "suggestion", "nit"]);

export const ReviewFindingSchema = z.object({
  id: z.string().min(1),
  bucket: FindingBucketSchema,
  severity: FindingSeveritySchema,
  title: z.string().min(1),
  detail: z.string().min(1),
  sources: z.array(z.string()).default([]),
  conflictSummary: z.string().optional(),
});

export const SynthesizeResultSchema = z.object({
  verdict: ReviewVerdictSchema,
  summary: z.string().min(1),
  actionable: z.array(ReviewFindingSchema).default([]),
  tradeoffs: z.array(ReviewFindingSchema).default([]),
  scopeRisks: z.array(ReviewFindingSchema).default([]),
  noopNotes: z.array(z.string()).default([]),
});

export const GateActionSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "Gate action must be a valid identifier");

export const SaveLensInputSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, "Lens id must be lowercase slug"),
  name: z.string().min(1),
  tags: z.array(z.string().min(1)).default(["custom"]),
  description: z.string().optional(),
  prompt: z.string().optional(),
});

export const GateDecisionSchema = z.object({
  action: GateActionSchema,
  selectedItemIds: z.array(z.string()).default([]),
  humanNote: z.string().optional(),
  extraLenses: z.array(z.string()).optional(),
  saveNoteAsLens: SaveLensInputSchema.optional(),
});

export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
export type FindingBucket = z.infer<typeof FindingBucketSchema>;
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type SynthesizeResult = z.infer<typeof SynthesizeResultSchema>;
export type GateAction = z.infer<typeof GateActionSchema>;
export type SaveLensInput = z.infer<typeof SaveLensInputSchema>;
export type GateDecision = z.infer<typeof GateDecisionSchema>;
