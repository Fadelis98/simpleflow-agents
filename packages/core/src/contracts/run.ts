import { z } from "zod";
import { NodeAccessSchema } from "./access.js";
import { GateActionSchema, GateDecisionSchema, SynthesizeResultSchema } from "./review.js";
import { FlowNodeKindSchema, SessionModeSchema } from "./flow.js";

export const RunStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "WAITING_HUMAN",
  "COMPLETED",
  "FAILED",
  "ABORTED",
]);

export const StepStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "SKIPPED",
  "WAITING_HUMAN",
  "FAILED",
]);

export const StepRecordSchema = z.object({
  id: z.string(),
  type: FlowNodeKindSchema,
  status: StepStatusSchema,
  iteration: z.number().int().positive().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  lenses: z.array(z.string()).optional(),
  artifactPath: z.string().optional(),
  sessionId: z.string().optional(),
  sessionMode: SessionModeSchema.optional(),
  degradedFromFork: z.boolean().optional(),
  outputText: z.string().optional(),
  data: z.unknown().optional(),
  exitCode: z.number().int().optional(),
  ok: z.boolean().optional(),
  command: z.array(z.string()).optional(),
  scriptSha256: z.string().optional(),
  action: GateActionSchema.optional(),
  decision: GateDecisionSchema.optional(),
  error: z.string().optional(),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  durationMs: z.number().optional(),
});

export const GateUpstreamItemSchema = z.object({
  stepId: z.string(),
  type: z.string(),
  provider: z.string().optional(),
  summary: z.string(),
  artifactPath: z.string().optional(),
  data: z.unknown().optional(),
});

export const GateRouteHintSchema = z.object({
  to: z.string(),
  when: z.string().optional(),
  label: z.string().optional(),
});

export const PendingGateSchema = z.object({
  stepId: z.string(),
  prompt: z.string().optional(),
  reviewFrom: z.string().optional(),
  review: SynthesizeResultSchema.optional(),
  upstream: z.array(GateUpstreamItemSchema).optional(),
  routes: z.array(GateRouteHintSchema).optional(),
  allowedActions: z.array(GateActionSchema),
  iteration: z.number().int().positive().optional(),
  requestedAt: z.string(),
});

export const GateReviewItemSummarySchema = z.object({
  id: z.string(),
  bucket: z.string(),
  title: z.string(),
});

export const GateHistoryEntrySchema = z.object({
  gateId: z.string(),
  iteration: z.number().int().positive(),
  action: GateActionSchema,
  decision: GateDecisionSchema,
  reviewFrom: z.string().optional(),
  selectedItems: z.array(GateReviewItemSummarySchema).default([]),
  unselectedItems: z.array(GateReviewItemSummarySchema).default([]),
  resolvedAt: z.string(),
});

export const GraphCursorSchema = z.object({
  readyQueue: z.array(z.string()).default([]),
  edgeFireCounts: z.record(z.string(), z.number().int().nonnegative()).default({}),
  nodeVisitCounts: z.record(z.string(), z.number().int().nonnegative()).default({}),
  totalStepsExecuted: z.number().int().nonnegative().default(0),
  executionOrder: z.array(z.string()).default([]),
  pendingGateInjections: z.record(z.string(), z.string()).default({}),
  deliveredGateOccurrences: z.record(z.string(), z.boolean()).optional(),
});

export const StepOverrideSchema = z.object({
  lenses: z.array(z.string()).optional(),
  provider: z.string().optional(),
  access: NodeAccessSchema.optional(),
  inject: z.string().optional(),
});

export const RunStateSchema = z.object({
  runId: z.string(),
  flowId: z.string(),
  flowName: z.string(),
  flowFilePath: z.string().optional(),
  flowPack: z.string().optional(),
  flowResourcesDir: z.string().optional(),
  flowScript: z.string().optional(),
  cwd: z.string(),
  status: RunStatusSchema,
  input: z.record(z.string(), z.unknown()).default({}),
  extraLenses: z.array(z.string()).default([]),
  stepOverrides: z.record(z.string(), StepOverrideSchema).optional(),
  inject: z.string().optional(),
  codingProviderOverride: z.string().optional(),
  decisionProviderOverride: z.string().optional(),
  currentStep: z.string().optional(),
  cursor: GraphCursorSchema,
  steps: z.record(z.string(), StepRecordSchema).default({}),
  gateHistory: z.array(GateHistoryEntrySchema).optional(),
  pendingGate: PendingGateSchema.optional(),
  error: z.string().optional(),
  forkedFrom: z
    .object({
      runId: z.string(),
      stepId: z.string(),
    })
    .optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const RunEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run.started"),
    ts: z.string(),
    runId: z.string(),
    flowId: z.string(),
    cwd: z.string(),
  }),
  z.object({
    type: z.literal("step.started"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    stepType: FlowNodeKindSchema,
    provider: z.string().optional(),
    iteration: z.number().int().positive().optional(),
    branchId: z.string().optional(),
  }),
  z.object({
    type: z.literal("step.stream"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    branchId: z.string().optional(),
    stream: z.enum(["stdout", "stderr", "assistant"]),
    chunk: z.string(),
  }),
  z.object({
    type: z.literal("step.completed"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    iteration: z.number().int().positive().optional(),
    sessionId: z.string().optional(),
    degradedFromFork: z.boolean().optional(),
    ok: z.boolean().optional(),
    exitCode: z.number().int().optional(),
    durationMs: z.number().optional(),
  }),
  z.object({
    type: z.literal("step.failed"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    iteration: z.number().int().positive().optional(),
    provider: z.string().optional(),
    sessionId: z.string().optional(),
    error: z.string(),
    durationMs: z.number().optional(),
  }),
  z.object({
    type: z.literal("run.retried"),
    ts: z.string(),
    runId: z.string(),
    mode: z.enum(["resume", "fresh"]),
    stepIds: z.array(z.string()),
    reusedStepIds: z.array(z.string()),
  }),
  z.object({
    type: z.literal("step.skipped"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    reason: z.string(),
    iteration: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal("edge.fired"),
    ts: z.string(),
    runId: z.string(),
    edgeId: z.string(),
    from: z.string(),
    to: z.string(),
  }),
  z.object({
    type: z.literal("gate.waiting"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    iteration: z.number().int().positive().optional(),
    pendingGate: PendingGateSchema,
  }),
  z.object({
    type: z.literal("gate.resolved"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
    iteration: z.number().int().positive().optional(),
    decision: GateDecisionSchema,
  }),
  z.object({
    type: z.literal("lens.saved"),
    ts: z.string(),
    runId: z.string(),
    lensId: z.string(),
    filePath: z.string(),
  }),
  z.object({
    type: z.literal("run.completed"),
    ts: z.string(),
    runId: z.string(),
    status: RunStatusSchema,
  }),
  z.object({
    type: z.literal("run.failed"),
    ts: z.string(),
    runId: z.string(),
    error: z.string(),
  }),
  z.object({
    type: z.literal("run.aborted"),
    ts: z.string(),
    runId: z.string(),
    stepId: z.string(),
  }),
]);

export const CliEnvelopeSchema = z.object({
  ok: z.boolean(),
  runId: z.string().optional(),
  status: RunStatusSchema.optional(),
  currentStep: z.string().optional(),
  outputs: z.record(z.string(), z.unknown()).optional(),
  pendingGate: PendingGateSchema.optional(),
  error: z.string().optional(),
  data: z.unknown().optional(),
});

export type RunStatus = z.infer<typeof RunStatusSchema>;
export type StepStatus = z.infer<typeof StepStatusSchema>;
export type StepRecord = z.infer<typeof StepRecordSchema>;
export type GateUpstreamItem = z.infer<typeof GateUpstreamItemSchema>;
export type GateRouteHint = z.infer<typeof GateRouteHintSchema>;
export type PendingGate = z.infer<typeof PendingGateSchema>;
export type GateReviewItemSummary = z.infer<typeof GateReviewItemSummarySchema>;
export type GateHistoryEntry = z.infer<typeof GateHistoryEntrySchema>;
export type GraphCursor = z.infer<typeof GraphCursorSchema>;
export type StepOverride = z.infer<typeof StepOverrideSchema>;
export type RunState = z.infer<typeof RunStateSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
export type CliEnvelope = z.infer<typeof CliEnvelopeSchema>;
