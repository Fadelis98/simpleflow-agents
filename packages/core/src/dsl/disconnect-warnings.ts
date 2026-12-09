import {
  isContextEdge,
  isControlEdge,
  resolveEffectiveAccess,
  type Flow,
  type FlowEdge,
  type FlowNode,
} from "../contracts/index.js";

export type FlowValidationWarningCode =
  | "SILENT_CONTEXT_DISCONNECT"
  | "CONTEXT_EDGE_RACE"
  | "GATE_LOOP_HISTORY_MISSING"
  | "PARALLEL_WRITE_BATCH"
  | "INPUT_KEY_UNUSED"
  | "INPUT_KEY_MISSING"
  | "CHECK_UNGUARDED_OUTGOING";

export interface FlowValidationWarning {
  code: FlowValidationWarningCode;
  from: string;
  to: string;
  message: string;
}

const TEMPLATE_BLOCK_RE = /\{\{([^}]+)\}\}/g;
const STEP_REF_RE = /\bsteps\.([A-Za-z0-9_-]+)\b/g;
const INPUT_REF_RE = /\binput\.([A-Za-z0-9_-]+)\b/g;

export function extractReferencedStepIds(prompt: string | undefined): Set<string> {
  const refs = new Set<string>();
  if (!prompt) return refs;
  const blockRe = new RegExp(TEMPLATE_BLOCK_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(prompt)) !== null) {
    const expr = match[1] ?? "";
    const stepRe = new RegExp(STEP_REF_RE.source, "g");
    let stepMatch: RegExpExecArray | null;
    while ((stepMatch = stepRe.exec(expr)) !== null) {
      if (stepMatch[1]) refs.add(stepMatch[1]);
    }
  }
  return refs;
}

export function extractReferencedInputKeys(text: string | undefined): Set<string> {
  const refs = new Set<string>();
  if (!text) return refs;
  const blockRe = new RegExp(TEMPLATE_BLOCK_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(text)) !== null) {
    const expr = match[1] ?? "";
    const inputRe = new RegExp(INPUT_REF_RE.source, "g");
    let inputMatch: RegExpExecArray | null;
    while ((inputMatch = inputRe.exec(expr)) !== null) {
      if (inputMatch[1]) refs.add(inputMatch[1]);
    }
  }
  return refs;
}

function buildControlAdj(flow: Flow): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const list = adj.get(edge.from) ?? [];
    list.push(edge.to);
    adj.set(edge.from, list);
  }
  return adj;
}

export function canReachViaControl(adj: Map<string, string[]>, startId: string, targetId: string): boolean {
  const visited = new Set<string>();
  const queue: string[] = [...(adj.get(startId) ?? [])];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === targetId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) queue.push(nxt);
    }
  }
  return false;
}

function buildForwardAdj(flow: Flow): Map<string, string[]> {
  const nodeOrder = new Map(flow.nodes.map((n, idx) => [n.id, idx]));
  const adj = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const fromIdx = nodeOrder.get(edge.from) ?? 0;
    const toIdx = nodeOrder.get(edge.to) ?? 0;
    if (toIdx <= fromIdx) continue;
    const list = adj.get(edge.from) ?? [];
    list.push(edge.to);
    adj.set(edge.from, list);
  }
  return adj;
}

function safeNodeAccess(node: FlowNode): string | undefined {
  try {
    return resolveEffectiveAccess(node);
  } catch {
    return undefined;
  }
}

export function detectSilentContextDisconnects(flow: Flow): FlowValidationWarning[] {
  const nodeMap = new Map<string, FlowNode>(flow.nodes.map((n) => [n.id, n]));
  const nodeOrder = new Map(flow.nodes.map((n, idx) => [n.id, idx]));
  const controlAdj = buildControlAdj(flow);
  const contextPairs = new Set<string>();

  for (const edge of flow.edges) {
    if (isContextEdge(edge)) {
      contextPairs.add(`${edge.from}~>${edge.to}`);
    }
  }

  const warnings: FlowValidationWarning[] = [];
  const emitted = new Set<string>();

  for (const src of flow.nodes) {
    if (src.kind === "gate") continue;
    const srcAccess = safeNodeAccess(src);
    if (!srcAccess || srcAccess === "write") continue;

    // Inspect direct downstream (src -> target) and 1-gate-hop downstream (src -> gate -> target)
    const candidates: string[] = [];
    for (const nextId of controlAdj.get(src.id) ?? []) {
      const nextNode = nodeMap.get(nextId);
      if (!nextNode) continue;
      if (nextNode.kind === "gate") {
        for (const afterGateId of controlAdj.get(nextNode.id) ?? []) {
          candidates.push(afterGateId);
        }
      } else {
        candidates.push(nextId);
      }
    }

    for (const targetId of candidates) {
      if (targetId === src.id) continue;
      // Do not demand backward context injection into upstream loop nodes (would break clean-room re-review)
      if (
        (nodeOrder.get(targetId) ?? 0) < (nodeOrder.get(src.id) ?? 0) &&
        canReachViaControl(controlAdj, targetId, src.id)
      ) {
        continue;
      }
      const target = nodeMap.get(targetId);
      if (!target || target.kind !== "agent") continue;
      const targetMode = target.session_mode ?? "fresh";
      if (targetMode !== "fresh") continue;

      const pairKey = `${src.id}->${target.id}`;
      if (emitted.has(pairKey)) continue;
      if (contextPairs.has(`${src.id}~>${target.id}`)) continue;

      const refs = extractReferencedStepIds(target.prompt);
      if (refs.has(src.id)) continue;

      emitted.add(pairKey);
      const extraHint =
        src.kind === "synthesize"
          ? " Gate routing only injects explicitly checked selectedItemIds + humanNote, not the full synthesis summary."
          : "";
      warnings.push({
        code: "SILENT_CONTEXT_DISCONNECT",
        from: src.id,
        to: target.id,
        message: `Node '${src.id}' (${src.kind}/${srcAccess}) feeds fresh agent '${target.id}' via control edge only; '->' does not pass output text.${extraHint} Add '${src.id} ~> ${target.id}' or reference '{{steps.${src.id}.outputText}}' in '${target.id}'.`,
      });
    }
  }

  return warnings;
}

function detectContextEdgeRaces(flow: Flow, nodeMap: Map<string, FlowNode>, controlAdj: Map<string, string[]>): FlowValidationWarning[] {
  const forwardAdj = buildForwardAdj(flow);
  const warnings: FlowValidationWarning[] = [];
  for (const edge of flow.edges) {
    if (!isContextEdge(edge)) continue;
    const src = nodeMap.get(edge.from);
    if (!src || src.kind === "gate") continue;
    if (!nodeMap.has(edge.to)) continue;
    const isForwardUpstream = canReachViaControl(forwardAdj, edge.from, edge.to);
    const isValidLoopFeedback =
      canReachViaControl(forwardAdj, edge.to, edge.from) && canReachViaControl(controlAdj, edge.from, edge.to);
    if (!isForwardUpstream && !isValidLoopFeedback) {
      warnings.push({
        code: "CONTEXT_EDGE_RACE",
        from: edge.from,
        to: edge.to,
        message: `Context edge '${edge.from} ~> ${edge.to}' has no control ordering ensuring '${edge.from}' completes before '${edge.to}'. Because '~>' does not schedule execution, '${edge.to}' may run concurrently with or before '${edge.from}' and receive empty context. Add a control edge '${edge.from} -> ${edge.to}' (or upstream dependency).`,
      });
    }
  }
  return warnings;
}

function detectGateLoopHistoryMissing(
  flow: Flow,
  nodeMap: Map<string, FlowNode>,
  controlAdj: Map<string, string[]>
): FlowValidationWarning[] {
  const warnings: FlowValidationWarning[] = [];
  const contextTargetsByGate = new Map<string, Set<string>>();
  for (const edge of flow.edges) {
    if (isContextEdge(edge)) {
      const set = contextTargetsByGate.get(edge.from) ?? new Set<string>();
      set.add(edge.to);
      contextTargetsByGate.set(edge.from, set);
    }
  }

  for (const node of flow.nodes) {
    if (node.kind !== "gate") continue;
    const loopingTargets = (controlAdj.get(node.id) ?? []).filter((t) => canReachViaControl(controlAdj, t, node.id));
    if (loopingTargets.length === 0) continue;

    // Collect all nodes that lie on any loop path starting from a looping target back to this gate
    const loopNodes = new Set<string>();
    for (const start of loopingTargets) {
      const visited = new Set<string>();
      const queue = [start];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === node.id || visited.has(cur)) continue;
        visited.add(cur);
        if (canReachViaControl(controlAdj, cur, node.id)) {
          loopNodes.add(cur);
          for (const nxt of controlAdj.get(cur) ?? []) {
            if (!visited.has(nxt)) queue.push(nxt);
          }
        }
      }
    }

    const ctxTargets = contextTargetsByGate.get(node.id) ?? new Set<string>();
    const hasLoopContextEdge = [...ctxTargets].some((id) => loopNodes.has(id) && nodeMap.has(id));
    if (!hasLoopContextEdge) {
      warnings.push({
        code: "GATE_LOOP_HISTORY_MISSING",
        from: node.id,
        to: loopingTargets[0]!,
        message: `Gate '${node.id}' loops back via '${loopingTargets.join(", ")}' but has no context edge ('${node.id} ~> [...]') feeding cumulative gateHistory back into the loop's reviewers/synthesizer. Add '${node.id} ~> [<reviewers>, <synth>]' to prevent Review Creep across rounds.`,
      });
    }
  }

  return warnings;
}

function detectParallelWriteBatches(flow: Flow, nodeMap: Map<string, FlowNode>): FlowValidationWarning[] {
  const warnings: FlowValidationWarning[] = [];
  const forwardAdj = buildForwardAdj(flow);
  const emittedKeys = new Set<string>();

  const checkGroup = (sourceLabel: string, targetIds: string[], isEntry: boolean) => {
    const uniqueWriteIds = [...new Set(targetIds)].filter((id) => {
      const n = nodeMap.get(id);
      return Boolean(n && n.kind !== "gate" && safeNodeAccess(n) === "write");
    });
    if (uniqueWriteIds.length < 2) return;

    // Keep nodes that are not ordered before/after one another on forward edges
    const concurrent = uniqueWriteIds.filter(
      (id) => !uniqueWriteIds.some((other) => other !== id && canReachViaControl(forwardAdj, other, id))
    );
    if (concurrent.length < 2) return;

    const sorted = [...concurrent].sort();
    const key = `${sourceLabel}=>${sorted.join(",")}`;
    if (emittedKeys.has(key)) return;
    emittedKeys.add(key);

    const msg = isEntry
      ? `Entry write nodes [${sorted.join(", ")}] run concurrently in the same workspace with no upstream coordinator. SimpleFlow will inject sibling awareness, but you must statically declare disjoint Owned Paths in each node's prompt (or add an upstream planning node with '~>' context edges).`
      : `Node '${sourceLabel}' fans out to concurrent write nodes [${sorted.join(", ")}] in the same workspace. SimpleFlow automatically injects an Owned Paths split contract into the upstream coordinator and sibling awareness into each write node; ensure '${sourceLabel} ~> [${sorted.join(", ")}]' (or upstream plan '~>') is connected so workers receive the split.`;

    warnings.push({
      code: "PARALLEL_WRITE_BATCH",
      from: sourceLabel,
      to: sorted.join(","),
      message: msg,
    });
  };

  // 1. Entry nodes (nodes with forward in-degree 0)
  const forwardIn = new Map<string, number>(flow.nodes.map((n) => [n.id, 0]));
  for (const [, targets] of forwardAdj.entries()) {
    for (const t of targets) forwardIn.set(t, (forwardIn.get(t) ?? 0) + 1);
  }
  const entryIds = flow.nodes.filter((n) => (forwardIn.get(n.id) ?? 0) === 0).map((n) => n.id);
  checkGroup("<entry>", entryIds, true);

  // 2. Outgoing control edges grouped by (from, when)
  const byFromAndWhen = new Map<string, { from: string; edges: FlowEdge[] }>();
  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const groupKey = `${edge.from}::${(edge.when ?? "").trim()}`;
    const bucket = byFromAndWhen.get(groupKey) ?? { from: edge.from, edges: [] };
    bucket.edges.push(edge);
    byFromAndWhen.set(groupKey, bucket);
  }

  for (const { from, edges } of byFromAndWhen.values()) {
    checkGroup(
      from,
      edges.map((e) => e.to),
      false
    );
  }

  return warnings;
}

export function detectInputKeyWarnings(
  flow: Flow,
  input: Record<string, unknown> | undefined,
  inject?: string
): FlowValidationWarning[] {
  const providedKeys = Object.keys(input ?? {});
  if (providedKeys.length === 0) return [];

  const referencedKeys = new Set<string>();
  for (const node of flow.nodes) {
    for (const k of extractReferencedInputKeys(node.prompt)) referencedKeys.add(k);
    for (const k of extractReferencedInputKeys(node.inject)) referencedKeys.add(k);
  }
  for (const k of extractReferencedInputKeys(inject)) referencedKeys.add(k);

  const warnings: FlowValidationWarning[] = [];
  for (const key of providedKeys) {
    if (!referencedKeys.has(key)) {
      warnings.push({
        code: "INPUT_KEY_UNUSED",
        from: "input",
        to: key,
        message: `Input field 'input.${key}' was provided but is never referenced via '{{input.${key}}}' in any node prompt; it will be ignored at runtime.`,
      });
    }
  }
  for (const key of referencedKeys) {
    if (!Object.prototype.hasOwnProperty.call(input ?? {}, key)) {
      warnings.push({
        code: "INPUT_KEY_MISSING",
        from: "input",
        to: key,
        message: `Flow references '{{input.${key}}}' but '--input-json' / '--input-file' did not provide '${key}'; it will render as empty string.`,
      });
    }
  }
  return warnings;
}

export function detectCheckUnguardedOutgoing(flow: Flow): FlowValidationWarning[] {
  const warnings: FlowValidationWarning[] = [];
  for (const node of flow.nodes) {
    if (node.kind !== "check") continue;
    const outgoing = flow.edges.filter((e) => isControlEdge(e) && e.from === node.id);
    if (outgoing.length === 0) continue;
    const hasUnconditional = outgoing.some((e) => !e.when);
    const statusPattern = new RegExp(`\\bsteps\\.${node.id}\\.(ok|exitCode)\\b`);
    const anyReferencesStatus = outgoing.some((e) => e.when && statusPattern.test(e.when));
    if (hasUnconditional || !anyReferencesStatus) {
      warnings.push({
        code: "CHECK_UNGUARDED_OUTGOING",
        from: node.id,
        to: outgoing.map((e) => e.to).join(", "),
        message: `Check node '${node.id}' has outgoing control edges without 'steps.${node.id}.ok' or 'steps.${node.id}.exitCode' guards; non-zero exit codes still complete the step.`,
      });
    }
  }
  return warnings;
}

export function detectFlowWarnings(flow: Flow): FlowValidationWarning[] {
  const nodeMap = new Map<string, FlowNode>(flow.nodes.map((n) => [n.id, n]));
  const controlAdj = buildControlAdj(flow);
  return [
    ...detectSilentContextDisconnects(flow),
    ...detectContextEdgeRaces(flow, nodeMap, controlAdj),
    ...detectGateLoopHistoryMissing(flow, nodeMap, controlAdj),
    ...detectParallelWriteBatches(flow, nodeMap),
    ...detectCheckUnguardedOutgoing(flow),
  ];
}
