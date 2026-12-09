import { isControlEdge, type Flow, type FlowGroup } from "../contracts/index.js";

function buildControlTopologySignature(flow: Flow, nodeId: string): string | null {
  const incoming: string[] = [];
  const outgoing: string[] = [];

  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    if (edge.to === nodeId) {
      incoming.push(JSON.stringify([edge.from, edge.when ?? "", edge.max ?? null, edge.label ?? ""]));
    }
    if (edge.from === nodeId) {
      outgoing.push(JSON.stringify([edge.to, edge.when ?? "", edge.max ?? null, edge.label ?? ""]));
    }
  }

  if (incoming.length === 0 && outgoing.length === 0) {
    return null;
  }

  incoming.sort();
  outgoing.sort();
  return JSON.stringify([incoming, outgoing]);
}

function findNewAutoGroups(flow: Flow): FlowGroup[] {
  const existingGroups = flow.groups ?? [];
  const groupedNodeIds = new Set<string>();
  const usedIds = new Set<string>(flow.nodes.map((n) => n.id));
  for (const group of existingGroups) {
    usedIds.add(group.id);
    for (const nid of group.nodeIds) {
      groupedNodeIds.add(nid);
    }
  }

  const buckets = new Map<string, string[]>();
  const bucketOrder: string[] = [];

  for (const node of flow.nodes) {
    if (groupedNodeIds.has(node.id)) continue;
    const sig = buildControlTopologySignature(flow, node.id);
    if (!sig) continue;
    const list = buckets.get(sig);
    if (list) {
      list.push(node.id);
    } else {
      buckets.set(sig, [node.id]);
      bucketOrder.push(sig);
    }
  }

  const newGroups: FlowGroup[] = [];
  let nextIdx = 1;
  for (const sig of bucketOrder) {
    const members = buckets.get(sig)!;
    if (members.length < 2) continue;
    while (usedIds.has(`group_${nextIdx}`)) {
      nextIdx += 1;
    }
    const id = `group_${nextIdx}`;
    usedIds.add(id);
    nextIdx += 1;
    newGroups.push({ id, nodeIds: members });
  }

  return newGroups;
}

/**
 * Deterministically groups ungrouped nodes that share identical incoming and outgoing
 * control edges into explicit `FlowGroup` entries. Preserves existing groups and is idempotent.
 */
export function autoGroupFlow(flow: Flow): Flow {
  const newGroups = findNewAutoGroups(flow);
  if (newGroups.length === 0) {
    return flow;
  }
  return {
    ...flow,
    groups: [...(flow.groups ?? []), ...newGroups],
  };
}

/**
 * Removes either a specific group (`groupId`) or all groups from `flow.groups`.
 * Underlying flat `nodes` and `edges` remain unchanged.
 */
export function ungroupFlow(flow: Flow, groupId?: string): Flow {
  const existing = flow.groups ?? [];
  if (existing.length === 0) return flow;
  if (groupId === undefined) {
    return { ...flow, groups: [] };
  }
  const next = existing.filter((g) => g.id !== groupId);
  if (next.length === existing.length) return flow;
  return { ...flow, groups: next };
}

/**
 * Returns true if `autoGroupFlow(flow)` would create at least one new group.
 */
export function hasAutoGroupCandidates(flow: Flow): boolean {
  return findNewAutoGroups(flow).length > 0;
}
