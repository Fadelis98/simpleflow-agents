import dagre from "@dagrejs/dagre";
import {
  applyNodeKindDefaults,
  isControlEdge,
  type Flow,
  type FlowEdge,
  type FlowEdgeKind,
  type FlowGroup,
  type FlowNode,
  type FlowNodeKind,
  type FlowNodePosition,
} from "@simpleflow/core/contracts";
import { detectLayoutBackEdges, type NodeSize } from "./edgeRouting.js";

export const NODE_WIDTH = 268;
export const NODE_HEIGHT = 118;
export const GROUP_PAD_X = 20;
export const GROUP_HEADER_HEIGHT = 36;
export const GROUP_PAD_TOP = 12;
export const GROUP_PAD_BOTTOM = 20;
export const GROUP_INNER_GAP = 24;

export type LayoutDirection = "TB" | "LR";
export type { NodeSize };

export interface LayoutSizeOptions {
  editable?: boolean;
  measuredSizes?: Map<string, NodeSize>;
}

export interface GroupBox {
  group: FlowGroup;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function estimateNodeHeight(node: FlowNode, editable = true): number {
  const supportsLenses = node.kind !== "gate" && node.kind !== "check";
  const hasMeta =
    (node.kind === "check" && Boolean(node.cmd?.length)) ||
    Boolean(node.provider) ||
    (Boolean(node.readonly) && node.kind === "agent") ||
    (Boolean(node.session_mode) && node.session_mode !== "fresh" && supportsLenses);

  let height = 56;
  if (hasMeta) height += 26;

  const lensCount = supportsLenses ? (node.lenses?.length ?? 0) : 0;
  if (supportsLenses && (lensCount > 0 || editable)) {
    height += 16;
    height += lensCount * 28;
    if (editable) height += 28;
  }
  return Math.max(76, height);
}

export function getNodeSize(
  node: FlowNode,
  measuredSizes?: Map<string, NodeSize>,
  editable = true
): NodeSize {
  const measured = measuredSizes?.get(node.id);
  if (measured && measured.width > 0 && measured.height > 0) {
    return {
      width: Math.round(measured.width),
      height: Math.round(measured.height),
    };
  }
  return {
    width: NODE_WIDTH,
    height: estimateNodeHeight(node, editable),
  };
}

export function getValidFlowGroups(flow: Flow): FlowGroup[] {
  const nodeIds = new Set(flow.nodes.map((n) => n.id));
  const seenNodes = new Set<string>();
  const valid: FlowGroup[] = [];
  for (const g of flow.groups ?? []) {
    const members = g.nodeIds.filter((id) => nodeIds.has(id) && !seenNodes.has(id));
    if (members.length === 0) continue;
    for (const id of members) seenNodes.add(id);
    valid.push({ ...g, nodeIds: members });
  }
  return valid;
}

function computeDagrePositions(
  flow: Flow,
  direction: LayoutDirection,
  options?: LayoutSizeOptions
): Map<string, FlowNodePosition> {
  const editable = options?.editable ?? true;
  const measuredSizes = options?.measuredSizes;
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "TB" ? 52 : 42,
    ranksep: direction === "TB" ? 92 : 104,
    marginx: 24,
    marginy: 24,
  });

  const validGroups = getValidFlowGroups(flow);
  const groupByNodeId = new Map<string, FlowGroup>();
  for (const grp of validGroups) {
    for (const nid of grp.nodeIds) {
      groupByNodeId.set(nid, grp);
    }
  }

  const nodeSizeById = new Map<string, NodeSize>(
    flow.nodes.map((node) => [node.id, getNodeSize(node, measuredSizes, editable)])
  );

  const unitIds: string[] = [];
  const unitSizes = new Map<string, NodeSize>();

  const addedGroups = new Set<string>();
  for (const node of flow.nodes) {
    const owner = groupByNodeId.get(node.id);
    if (owner) {
      if (addedGroups.has(owner.id)) continue;
      addedGroups.add(owner.id);
      const memberSizes = owner.nodeIds.map((nid) => nodeSizeById.get(nid) ?? { width: NODE_WIDTH, height: NODE_HEIGHT });
      const count = memberSizes.length;
      const width =
        direction === "TB"
          ? memberSizes.reduce((sum, s) => sum + s.width, 0) + (count - 1) * GROUP_INNER_GAP + 2 * GROUP_PAD_X
          : Math.max(...memberSizes.map((s) => s.width), NODE_WIDTH) + 2 * GROUP_PAD_X;
      const height =
        direction === "TB"
          ? GROUP_HEADER_HEIGHT + GROUP_PAD_TOP + Math.max(...memberSizes.map((s) => s.height), NODE_HEIGHT) + GROUP_PAD_BOTTOM
          : GROUP_HEADER_HEIGHT +
            GROUP_PAD_TOP +
            memberSizes.reduce((sum, s) => sum + s.height, 0) +
            (count - 1) * GROUP_INNER_GAP +
            GROUP_PAD_BOTTOM;
      const unitId = `grp:${owner.id}`;
      g.setNode(unitId, { width, height });
      unitSizes.set(unitId, { width, height });
      unitIds.push(unitId);
    } else {
      const size = nodeSizeById.get(node.id) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
      g.setNode(node.id, { width: size.width, height: size.height });
      unitSizes.set(node.id, size);
      unitIds.push(node.id);
    }
  }

  const controlUnitEdges: Array<{ from: string; to: string }> = [];
  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const fromOwner = groupByNodeId.get(edge.from);
    const toOwner = groupByNodeId.get(edge.to);
    const fromUnit = fromOwner ? `grp:${fromOwner.id}` : edge.from;
    const toUnit = toOwner ? `grp:${toOwner.id}` : edge.to;
    if (fromUnit === toUnit) continue;
    controlUnitEdges.push({ from: fromUnit, to: toUnit });
  }

  const backEdgeKeys = detectLayoutBackEdges(unitIds, controlUnitEdges);
  const addedEdges = new Set<string>();
  for (const edge of controlUnitEdges) {
    const edgeKey = `${edge.from}->${edge.to}`;
    if (backEdgeKeys.has(edgeKey) || addedEdges.has(edgeKey)) continue;
    addedEdges.add(edgeKey);
    g.setEdge(edge.from, edge.to);
  }

  dagre.layout(g);

  const positions = new Map<string, FlowNodePosition>();
  for (const grp of validGroups) {
    const unitId = `grp:${grp.id}`;
    const laid = g.node(unitId);
    const size = unitSizes.get(unitId);
    if (!laid || !size) continue;
    const groupLeft = Math.round(laid.x - size.width / 2);
    const groupTop = Math.round(laid.y - size.height / 2);
    let cursorX = groupLeft + GROUP_PAD_X;
    let cursorY = groupTop + GROUP_HEADER_HEIGHT + GROUP_PAD_TOP;
    for (const nid of grp.nodeIds) {
      const mSize = nodeSizeById.get(nid) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
      if (direction === "TB") {
        positions.set(nid, { x: cursorX, y: groupTop + GROUP_HEADER_HEIGHT + GROUP_PAD_TOP });
        cursorX += mSize.width + GROUP_INNER_GAP;
      } else {
        positions.set(nid, { x: groupLeft + GROUP_PAD_X, y: cursorY });
        cursorY += mSize.height + GROUP_INNER_GAP;
      }
    }
  }

  for (const node of flow.nodes) {
    if (positions.has(node.id)) continue;
    const laid = g.node(node.id);
    const size = nodeSizeById.get(node.id) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
    positions.set(
      node.id,
      laid ? { x: Math.round(laid.x - size.width / 2), y: Math.round(laid.y - size.height / 2) } : { x: 40, y: 40 }
    );
  }
  return positions;
}

export function computeGroupBoxes(
  flow: Flow,
  positions: Map<string, FlowNodePosition>,
  options?: LayoutSizeOptions
): GroupBox[] {
  const editable = options?.editable ?? true;
  const measuredSizes = options?.measuredSizes;
  const nodeById = new Map(flow.nodes.map((n) => [n.id, n]));
  const validGroups = getValidFlowGroups(flow);
  const boxes: GroupBox[] = [];
  for (const group of validGroups) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const nid of group.nodeIds) {
      const pos = positions.get(nid);
      if (!pos) continue;
      const node = nodeById.get(nid);
      const size = node ? getNodeSize(node, measuredSizes, editable) : { width: NODE_WIDTH, height: NODE_HEIGHT };
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + size.width);
      maxY = Math.max(maxY, pos.y + size.height);
    }
    if (!Number.isFinite(minX)) continue;
    const x = Math.round(minX - GROUP_PAD_X);
    const y = Math.round(minY - GROUP_HEADER_HEIGHT - GROUP_PAD_TOP);
    const width = Math.round(maxX - minX + 2 * GROUP_PAD_X);
    const height = Math.round(maxY - minY + GROUP_HEADER_HEIGHT + GROUP_PAD_TOP + GROUP_PAD_BOTTOM);
    boxes.push({ group, x, y, width, height });
  }
  return boxes;
}

export function computeLayout(
  flow: Flow,
  direction: LayoutDirection,
  options?: LayoutSizeOptions
): Map<string, FlowNodePosition> {
  const fallback = computeDagrePositions(flow, direction, options);
  const out = new Map<string, FlowNodePosition>();
  for (const node of flow.nodes) {
    out.set(node.id, node.pos ?? fallback.get(node.id) ?? { x: 40, y: 40 });
  }
  return out;
}

export function autoLayoutFlow(
  flow: Flow,
  direction: LayoutDirection,
  options?: LayoutSizeOptions
): Flow {
  const positions = computeDagrePositions(flow, direction, options);
  return {
    ...flow,
    nodes: flow.nodes.map((n) => ({
      ...n,
      pos: positions.get(n.id) ?? n.pos,
    })),
  };
}

export function createNewFlowTemplate(existingIds: string[]): Flow {
  const taken = new Set(existingIds);
  let idx = 1;
  while (taken.has(`custom-flow-${idx}`)) idx += 1;
  const id = `custom-flow-${idx}`;

  return {
    id,
    name: `Custom Flow ${idx}`,
    description: "Editable graph workflow",
    version: "1",
    max_steps: 50,
    concurrency: 4,
    lenses: [],
    inlineLenses: [],
    groups: [],
    nodes: [
      applyNodeKindDefaults({
        id: "implement",
        kind: "agent",
        name: "Implement",
        prompt: "Execute the engineering task:\n{{input.task}}",
        lenses: ["abstraction-level-check"],
      }),
      applyNodeKindDefaults({
        id: "review",
        kind: "agent",
        name: "Independent Review",
        readonly: true,
        prompt: "Independently review the current changes for correctness and tradeoffs.",
        lenses: ["tradeoff-over-patching"],
      }),
      applyNodeKindDefaults({
        id: "human_gate",
        kind: "gate",
        name: "Human Gate",
        prompt: "Approve or request revision.",
        lenses: [],
      }),
    ],
    edges: [
      { id: "implement->review", from: "implement", to: "review", kind: "control" },
      { id: "review->human_gate", from: "review", to: "human_gate", kind: "control" },
    ],
    source: "user",
  };
}

export function addNodeToFlow(flow: Flow, kind: FlowNodeKind): { flow: Flow; nodeId: string } {
  const existing = new Set(flow.nodes.map((n) => n.id));
  let idx = 1;
  while (existing.has(`${kind}_${idx}`)) idx += 1;
  const id = `${kind}_${idx}`;

  const lastNode = flow.nodes[flow.nodes.length - 1];
  const basePos = lastNode?.pos
    ? { x: Math.round(lastNode.pos.x), y: Math.round(lastNode.pos.y + 160) }
    : undefined;

  const newNode = applyNodeKindDefaults({
    id,
    kind,
    name: `${kind.charAt(0).toUpperCase() + kind.slice(1)} ${idx}`,
    prompt:
      kind === "agent"
        ? "Describe this agent stage's task:\n{{input.task}}"
        : kind === "gate"
          ? "Review upstream findings and decide the next transition."
          : undefined,
    ...(kind === "check" ? { cmd: ["echo", "ok"] } : {}),
    lenses: [],
    pos: basePos,
  });

  return {
    nodeId: id,
    flow: {
      ...flow,
      nodes: [...flow.nodes, newNode],
    },
  };
}

export function updateNodeInFlow(flow: Flow, nodeId: string, patch: Partial<FlowNode>): Flow {
  return {
    ...flow,
    nodes: flow.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch, id: nodeId } : n)),
  };
}

export function deleteNodeFromFlow(flow: Flow, nodeId: string): Flow {
  if (flow.nodes.length <= 1) return flow;
  const nextGroups = (flow.groups ?? [])
    .map((g) => ({ ...g, nodeIds: g.nodeIds.filter((id) => id !== nodeId) }))
    .filter((g) => g.nodeIds.length > 0);
  return {
    ...flow,
    groups: nextGroups,
    nodes: flow.nodes.filter((n) => n.id !== nodeId),
    edges: flow.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
  };
}

export function shiftGroupNodesInFlow(
  flow: Flow,
  groupId: string,
  dx: number,
  dy: number,
  fallbackPositions: Map<string, FlowNodePosition>
): Flow {
  const grp = (flow.groups ?? []).find((g) => g.id === groupId);
  if (!grp || (dx === 0 && dy === 0)) return flow;
  const memberSet = new Set(grp.nodeIds);
  return {
    ...flow,
    nodes: flow.nodes.map((n) => {
      if (!memberSet.has(n.id)) return n;
      const base = n.pos ?? fallbackPositions.get(n.id) ?? { x: 40, y: 40 };
      return {
        ...n,
        pos: { x: Math.round(base.x + dx), y: Math.round(base.y + dy) },
      };
    }),
  };
}

export function addEdgeToFlow(
  flow: Flow,
  from: string,
  to: string,
  kind: FlowEdgeKind = "control"
): { flow: Flow; edgeId: string } {
  const op = kind === "context" ? "~>" : "->";
  const baseId = `${from}${op}${to}`;
  let suffix = 1;
  let edgeId = baseId;
  const existingIds = new Set(flow.edges.map((e) => e.id));
  while (existingIds.has(edgeId)) {
    suffix += 1;
    edgeId = `${baseId}#${suffix}`;
  }

  const nextEdge: FlowEdge = { id: edgeId, from, to, kind };
  return {
    edgeId,
    flow: {
      ...flow,
      edges: [...flow.edges, nextEdge],
    },
  };
}

export function updateEdgeInFlow(flow: Flow, edgeId: string, patch: Partial<FlowEdge>): Flow {
  return {
    ...flow,
    edges: flow.edges.map((e) => {
      if (e.id !== edgeId) return e;
      const merged: FlowEdge = { ...e, ...patch, id: edgeId };
      if (merged.kind === "context") {
        delete merged.when;
        delete merged.max;
      }
      return merged;
    }),
  };
}

export function deleteEdgeFromFlow(flow: Flow, edgeId: string): Flow {
  return {
    ...flow,
    edges: flow.edges.filter((e) => e.id !== edgeId),
  };
}

export function attachLensToNode(flow: Flow, nodeId: string, lensId: string): Flow {
  return {
    ...flow,
    nodes: flow.nodes.map((n) => {
      if (n.id !== nodeId || n.kind === "gate" || n.kind === "check") return n;
      const cur = n.lenses ?? [];
      if (cur.includes(lensId)) return n;
      return { ...n, lenses: [...cur, lensId] };
    }),
  };
}

export function removeLensFromNode(flow: Flow, nodeId: string, lensId: string): Flow {
  return {
    ...flow,
    nodes: flow.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      return { ...n, lenses: (n.lenses ?? []).filter((id) => id !== lensId) };
    }),
  };
}

export function duplicateNodeInFlow(flow: Flow, nodeId: string): { flow: Flow; nodeId: string } | null {
  const source = flow.nodes.find((n) => n.id === nodeId);
  if (!source) return null;
  const existing = new Set(flow.nodes.map((n) => n.id));
  let idx = 2;
  let nextId = `${source.id}_${idx}`;
  while (existing.has(nextId)) {
    idx += 1;
    nextId = `${source.id}_${idx}`;
  }
  const cloned: FlowNode = {
    ...source,
    id: nextId,
    name: source.name ? `${source.name} (${idx})` : `${source.id} (${idx})`,
    lenses: [...(source.lenses ?? [])],
    pos: source.pos ? { x: Math.round(source.pos.x + 48), y: Math.round(source.pos.y + 48) } : undefined,
  };
  return {
    nodeId: nextId,
    flow: {
      ...flow,
      nodes: [...flow.nodes, cloned],
    },
  };
}
