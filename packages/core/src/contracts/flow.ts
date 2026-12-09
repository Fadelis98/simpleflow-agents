import { z } from "zod";
import { NodeAccessSchema, resolveEffectiveAccess } from "./access.js";
import { GateActionSchema } from "./review.js";

export const SessionModeSchema = z.enum(["fresh", "resume", "fork"]);

export const OutputSchemaRefSchema = z.union([
  z.enum(["SynthesizeResult", "JsonObject"]),
  z.object({
    type: z.literal("json_schema"),
    required: z.array(z.string()).optional(),
    properties: z.record(z.string(), z.unknown()).optional(),
  }),
]);

export const SlugIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-_]*$/, "ID must be a lowercase slug");

export const NodeIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "Invalid node id");

export const FlowNodeKindSchema = z.enum(["agent", "synthesize", "gate", "check"]);

export const FlowGroupSchema = z.object({
  id: NodeIdSchema,
  name: z.string().optional(),
  nodeIds: z.array(NodeIdSchema).min(1),
});

export const FlowNodePositionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export const InlineLensSchema = z.object({
  id: SlugIdSchema,
  name: z.string().min(1),
  tags: z.array(z.string().min(1)).default([]),
  description: z.string().default(""),
  prompt: z.string().min(1),
});

export const DEFAULT_GATE_ACTIONS: Array<z.infer<typeof GateActionSchema>> = [
  "approve",
  "revise_resume",
  "revise_fresh",
  "re_review",
  "abort",
];

export const FlowNodeSchema = z.object({
  id: NodeIdSchema,
  kind: FlowNodeKindSchema,
  name: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  prompt: z.string().optional(),
  session_mode: SessionModeSchema.optional(),
  session_from: z.union([z.string(), z.array(z.string())]).optional(),
  access: NodeAccessSchema.optional(),
  readonly: z.boolean().optional(),
  lenses: z.array(z.string()).default([]),
  inject: z.string().optional(),
  output_schema: OutputSchemaRefSchema.optional(),
  timeout_ms: z.number().int().positive().optional(),
  cmd: z.array(z.string().min(1)).min(1).optional(),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  from: z.union([z.string(), z.array(z.string())]).optional(),
  review_from: z.string().optional(),
  allowed_actions: z.array(GateActionSchema).optional(),
  pos: FlowNodePositionSchema.optional(),
}).strict();

export const FlowEdgeKindSchema = z.enum(["control", "context"]);

export const FlowEdgeSchema = z
  .object({
    id: z.string().min(1),
    from: NodeIdSchema,
    to: NodeIdSchema,
    kind: FlowEdgeKindSchema.default("control"),
    when: z.string().optional(),
    label: z.string().optional(),
    max: z.number().int().min(1).max(50).optional(),
  })
  .superRefine((edge, ctx) => {
    if (edge.kind === "context") {
      if (edge.when !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["when"],
          message: `Context edge '${edge.id}' cannot specify 'when'.`,
        });
      }
      if (edge.max !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["max"],
          message: `Context edge '${edge.id}' cannot specify 'max'.`,
        });
      }
    }
  });

export type FlowEdgeKind = z.infer<typeof FlowEdgeKindSchema>;

export function isControlEdge(edge: { kind?: FlowEdgeKind }): boolean {
  return (edge.kind ?? "control") === "control";
}

export function isContextEdge(edge: { kind?: FlowEdgeKind }): boolean {
  return edge.kind === "context";
}

export const FlowSchema = z.object({
  id: SlugIdSchema,
  name: z.string().min(1),
  description: z.string().default(""),
  version: z.string().default("1"),
  resourcesDir: z.string().optional(),
  default_coding_provider: z.string().optional(),
  default_decision_provider: z.string().optional(),
  max_steps: z.number().int().min(1).max(200).default(50),
  concurrency: z.number().int().min(1).max(16).default(4),
  lenses: z.array(z.string()).default([]),
  inlineLenses: z.array(InlineLensSchema).default([]),
  groups: z.array(FlowGroupSchema).default([]),
  nodes: z.array(FlowNodeSchema).min(1),
  edges: z.array(FlowEdgeSchema).default([]),
  source: z.enum(["preset", "global", "project", "user", "file", "inline"]).optional(),
  pack: z.string().optional(),
  filePath: z.string().optional(),
  rawScript: z.string().optional(),
});

export type SessionMode = z.infer<typeof SessionModeSchema>;
export type OutputSchemaRef = z.infer<typeof OutputSchemaRefSchema>;
export type FlowNodeKind = z.infer<typeof FlowNodeKindSchema>;
export type FlowGroup = z.infer<typeof FlowGroupSchema>;
export type FlowNodePosition = z.infer<typeof FlowNodePositionSchema>;
export type InlineLens = z.infer<typeof InlineLensSchema>;
export type FlowNode = z.infer<typeof FlowNodeSchema>;
export type FlowEdge = z.infer<typeof FlowEdgeSchema>;
export type Flow = z.infer<typeof FlowSchema>;

export function applyNodeKindDefaults(node: FlowNode): FlowNode {
  const base = { ...node, lenses: node.lenses ?? [] };
  if (base.kind === "gate") {
    return {
      ...base,
      allowed_actions:
        base.allowed_actions && base.allowed_actions.length > 0
          ? base.allowed_actions
          : [...DEFAULT_GATE_ACTIONS],
    };
  }

  if (base.kind === "check") {
    return base;
  }

  // Keep conflicting explicit (access, readonly) intact so validator surfaces an explicit error.
  const hasExplicitConflict =
    base.access !== undefined &&
    base.readonly !== undefined &&
    ((base.access === "write" && base.readonly === true) ||
      ((base.access === "readonly" || base.access === "none") && base.readonly === false));

  const effectiveAccess = hasExplicitConflict ? base.access : resolveEffectiveAccess(base);
  const effectiveReadonly = hasExplicitConflict ? base.readonly : effectiveAccess !== "write";

  switch (base.kind) {
    case "agent":
      return {
        ...base,
        session_mode: base.session_mode ?? "fresh",
        access: effectiveAccess,
        readonly: effectiveReadonly,
      };
    case "synthesize":
      return {
        ...base,
        access: effectiveAccess,
        readonly: effectiveReadonly,
        output_schema: base.output_schema ?? "SynthesizeResult",
      };
  }
}
