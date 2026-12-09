import { z } from "zod";
import type { FlowNodeKind } from "./flow.js";

export const NodeAccessSchema = z.enum(["none", "readonly", "write"]);
export type NodeAccess = z.infer<typeof NodeAccessSchema>;

export interface AccessConfigurableNode {
  id: string;
  kind: FlowNodeKind;
  access?: NodeAccess;
  readonly?: boolean;
}

export function defaultAccessForKind(kind: FlowNodeKind): NodeAccess | undefined {
  switch (kind) {
    case "agent":
      return "write";
    case "synthesize":
      return "none";
    case "gate":
    case "check":
      return undefined;
  }
}

export function isLlmNode(node: { kind: FlowNodeKind }): boolean {
  return node.kind === "agent" || node.kind === "synthesize";
}

export function validateNodeAccessConflict(node: AccessConfigurableNode): string | undefined {
  if (!isLlmNode(node)) {
    if (node.access !== undefined) {
      const label = node.kind === "gate" ? "Gate" : "Check";
      return `${label} node '${node.id}' cannot declare access='${node.access}'.`;
    }
    return undefined;
  }
  if (node.access !== undefined && node.readonly !== undefined) {
    if (node.access === "write" && node.readonly === true) {
      return `Node '${node.id}' has conflicting access='write' and readonly=true.`;
    }
    if ((node.access === "readonly" || node.access === "none") && node.readonly === false) {
      return `Node '${node.id}' has conflicting access='${node.access}' and readonly=false.`;
    }
  }
  return undefined;
}

export function resolveEffectiveAccess(
  node: AccessConfigurableNode,
  override?: { access?: NodeAccess }
): NodeAccess | undefined {
  if (!isLlmNode(node)) return undefined;
  const conflict = validateNodeAccessConflict(node);
  if (conflict) {
    throw new Error(conflict);
  }
  if (override?.access !== undefined) {
    return override.access;
  }
  if (node.access !== undefined) {
    return node.access;
  }
  if (node.readonly === true) {
    return "readonly";
  }
  if (node.readonly === false) {
    return "write";
  }
  return defaultAccessForKind(node.kind);
}
