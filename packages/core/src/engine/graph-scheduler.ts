import {
  isControlEdge,
  resolveEffectiveAccess,
  type Flow,
  type FlowEdge,
  type FlowNode,
  type GraphCursor,
  type RunState,
} from "../contracts/index.js";
import { evaluateCondition, type ExprContext } from "../expr.js";
import { buildVisitsMap } from "./step-helpers.js";

export function isBackEdge(edge: FlowEdge, nodeOrder: Map<string, number>): boolean {
  const fromIdx = nodeOrder.get(edge.from) ?? 0;
  const toIdx = nodeOrder.get(edge.to) ?? 0;
  return toIdx <= fromIdx;
}

export function computeEntryNodes(flow: Flow): string[] {
  const controlEdges = flow.edges.filter(isControlEdge);
  const totalInDegree = new Map<string, number>();
  for (const node of flow.nodes) {
    totalInDegree.set(node.id, 0);
  }
  for (const edge of controlEdges) {
    totalInDegree.set(edge.to, (totalInDegree.get(edge.to) ?? 0) + 1);
  }
  const strictEntries = flow.nodes.filter((n) => (totalInDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (strictEntries.length > 0) return strictEntries;

  const nodeOrder = new Map(flow.nodes.map((n, idx) => [n.id, idx]));
  const forwardInDegree = new Map<string, number>();
  for (const node of flow.nodes) {
    forwardInDegree.set(node.id, 0);
  }
  for (const edge of controlEdges) {
    if (!isBackEdge(edge, nodeOrder)) {
      forwardInDegree.set(edge.to, (forwardInDegree.get(edge.to) ?? 0) + 1);
    }
  }
  const entries = flow.nodes.filter((n) => (forwardInDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (entries.length > 0) return entries;
  return flow.nodes[0] ? [flow.nodes[0].id] : [];
}

export function canReachForward(flow: Flow, fromId: string, targetId: string): boolean {
  if (fromId === targetId) return false;
  const nodeOrder = new Map(flow.nodes.map((n, idx) => [n.id, idx]));
  const forwardAdj = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (isControlEdge(edge) && !isBackEdge(edge, nodeOrder)) {
      const list = forwardAdj.get(edge.from) ?? [];
      list.push(edge.to);
      forwardAdj.set(edge.from, list);
    }
  }

  const visited = new Set<string>([fromId]);
  const queue: string[] = [...(forwardAdj.get(fromId) ?? [])];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === targetId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const nxt of forwardAdj.get(cur) ?? []) {
      if (!visited.has(nxt)) queue.push(nxt);
    }
  }
  return false;
}

export function partitionRunnableBatch(
  flow: Flow,
  readyQueue: string[]
): { batch: FlowNode[]; deferred: string[] } {
  const nodeMap = new Map(flow.nodes.map((n) => [n.id, n]));
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of readyQueue) {
    if (!seen.has(id) && nodeMap.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  const runnable: FlowNode[] = [];
  const deferred: string[] = [];

  for (const id of uniqueIds) {
    const blockedByPeer = uniqueIds.some((other) => other !== id && canReachForward(flow, other, id));
    if (blockedByPeer) {
      deferred.push(id);
    } else {
      runnable.push(nodeMap.get(id)!);
    }
  }

  const nonGates = runnable.filter((n) => n.kind !== "gate");
  const gates = runnable.filter((n) => n.kind === "gate");

  if (nonGates.length > 0) {
    const firstIsWrite = resolveEffectiveAccess(nonGates[0]!) === "write";
    const aligned = nonGates.filter((n) => (resolveEffectiveAccess(n) === "write") === firstIsWrite);
    const heldForRwIsolation = nonGates
      .filter((n) => (resolveEffectiveAccess(n) === "write") !== firstIsWrite)
      .map((n) => n.id);
    return {
      batch: aligned,
      deferred: [...deferred, ...heldForRwIsolation, ...gates.map((g) => g.id)],
    };
  }

  if (gates.length > 0) {
    return {
      batch: [gates[0]!],
      deferred: [...deferred, ...gates.slice(1).map((g) => g.id)],
    };
  }

  return { batch: [], deferred };
}

export function evaluateOutgoingEdges(
  flow: Flow,
  sourceNodeId: string,
  exprCtx: ExprContext,
  cursor: GraphCursor
): { firedEdges: FlowEdge[]; nextNodeIds: string[] } {
  const firedEdges: FlowEdge[] = [];
  const nextNodeIds: string[] = [];

  const rawVisits =
    exprCtx.visits && typeof exprCtx.visits === "object" && !Array.isArray(exprCtx.visits)
      ? (exprCtx.visits as Record<string, unknown>)
      : {};
  const normalizedVisits: Record<string, unknown> = buildVisitsMap(cursor.nodeVisitCounts, flow);
  for (const [k, v] of Object.entries(rawVisits)) {
    if (v !== undefined) normalizedVisits[k] = v;
  }
  const effectiveCtx: ExprContext = { ...exprCtx, visits: normalizedVisits };

  for (const edge of flow.edges) {
    if (!isControlEdge(edge) || edge.from !== sourceNodeId) continue;
    const count = cursor.edgeFireCounts[edge.id] ?? 0;
    if (edge.max !== undefined && count >= edge.max) {
      continue;
    }
    if (edge.when && !evaluateCondition(edge.when, effectiveCtx)) {
      continue;
    }
    cursor.edgeFireCounts[edge.id] = count + 1;
    firedEdges.push(edge);
    nextNodeIds.push(edge.to);
  }

  return { firedEdges, nextNodeIds };
}

export function resolveGraphForkTarget(
  flow: Flow,
  fromStepId: string,
  sourceState: RunState
): { cursor: GraphCursor; keepStepIds: Set<string> } {
  const targetExists = flow.nodes.some((n) => n.id === fromStepId);
  if (!targetExists) {
    const ids = flow.nodes.map((n) => n.id).join(", ");
    throw new Error(`Node '${fromStepId}' not found in flow '${flow.id}'. Nodes: [${ids}].`);
  }

  const order = sourceState.cursor.executionOrder ?? [];
  let keptOrder: string[] = [];
  const lastIdx = order.lastIndexOf(fromStepId);
  if (lastIdx >= 0) {
    keptOrder = order.slice(0, lastIdx + 1);
  } else {
    const sorted = Object.values(sourceState.steps).sort((a, b) =>
      (a.completedAt ?? a.startedAt).localeCompare(b.completedAt ?? b.startedAt)
    );
    for (const rec of sorted) {
      keptOrder.push(rec.id);
      if (rec.id === fromStepId) break;
    }
    if (!keptOrder.includes(fromStepId)) {
      keptOrder.push(fromStepId);
    }
  }

  const keepStepIds = new Set(keptOrder);
  const nodeVisitCounts: Record<string, number> = {};
  for (const id of keptOrder) {
    nodeVisitCounts[id] = (nodeVisitCounts[id] ?? 0) + 1;
  }

  const keptSteps: RunState["steps"] = {};
  for (const [id, rec] of Object.entries(sourceState.steps)) {
    if (keepStepIds.has(id)) {
      keptSteps[id] = rec;
    }
  }

  const reconstructedEdgeFireCounts: Record<string, number> = {};
  const priorOrder = keptOrder.slice(0, -1);
  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const sourceCount = sourceState.cursor.edgeFireCounts[edge.id] ?? 0;
    if (sourceCount <= 0) continue;
    // Count prior (from -> to) causal transitions strictly before the fork point's outgoing evaluation
    let matched = 0;
    const usedTo = new Set<number>();
    for (let i = 0; i < priorOrder.length; i += 1) {
      if (priorOrder[i] !== edge.from) continue;
      for (let j = i + 1; j < keptOrder.length; j += 1) {
        if (!usedTo.has(j) && keptOrder[j] === edge.to) {
          usedTo.add(j);
          matched += 1;
          break;
        }
      }
    }
    const count = Math.min(sourceCount, matched);
    if (count > 0) {
      reconstructedEdgeFireCounts[edge.id] = count;
    }
  }

  const tempCursor: GraphCursor = {
    readyQueue: [],
    edgeFireCounts: reconstructedEdgeFireCounts,
    nodeVisitCounts,
    totalStepsExecuted: keptOrder.length,
    executionOrder: keptOrder,
    pendingGateInjections: {},
  };

  const packName = flow.pack ?? sourceState.flowPack;
  const packResources = flow.resourcesDir ?? sourceState.flowResourcesDir ?? "";
  const exprCtx: ExprContext = {
    input: sourceState.input,
    state: {
      runId: sourceState.runId,
      flowId: sourceState.flowId,
      status: sourceState.status,
    },
    steps: keptSteps,
    visits: buildVisitsMap(nodeVisitCounts, flow),
    ...(packName ? { pack: { name: packName, resources: packResources } } : {}),
  };

  const { nextNodeIds } = evaluateOutgoingEdges(flow, fromStepId, exprCtx, tempCursor);
  tempCursor.readyQueue = nextNodeIds;

  return { cursor: tempCursor, keepStepIds };
}
