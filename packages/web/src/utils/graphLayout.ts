import dagre from "@dagrejs/dagre";
import {
  applyNodeKindDefaults,
  isControlEdge,
  type Flow,
  type FlowEdge,
  type FlowEdgeKind,
  type FlowNode,
  type FlowNodeKind,
  type FlowNodePosition,
} from "@simpleflow/core/contracts";

export const NODE_WIDTH = 268;
export const NODE_HEIGHT = 118;

export type LayoutDirection = "TB" | "LR";

function computeDagrePositions(flow: Flow, direction: LayoutDirection): Map<string, FlowNodePosition> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "TB" ? 48 : 36,
    ranksep: direction === "TB" ? 72 : 90,
    marginx: 24,
    marginy: 24,
  });

  const nodeOrder = new Map(flow.nodes.map((n, i) => [n.id, i]));
  for (const node of flow.nodes) {
    g.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }

  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const fromIdx = nodeOrder.get(edge.from) ?? 0;
    const toIdx = nodeOrder.get(edge.to) ?? 0;
    const isBack = toIdx <= fromIdx;
    if (!isBack) {
      g.setEdge(edge.from, edge.to);
    }
  }

  dagre.layout(g);

  const positions = new Map<string, FlowNodePosition>();
  for (const node of flow.nodes) {
    const laid = g.node(node.id);
    if (laid) {
      positions.set(node.id, {
        x: Math.round(laid.x - NODE_WIDTH / 2),
        y: Math.round(laid.y - NODE_HEIGHT / 2),
      });
    } else {
      positions.set(node.id, { x: 40, y: 40 });
    }
  }
  return positions;
}

export function computeLayout(flow: Flow, direction: LayoutDirection): Map<string, FlowNodePosition> {
  const fallback = computeDagrePositions(flow, direction);
  const out = new Map<string, FlowNodePosition>();
  for (const node of flow.nodes) {
    out.set(node.id, node.pos ?? fallback.get(node.id) ?? { x: 40, y: 40 });
  }
  return out;
}

export function autoLayoutFlow(flow: Flow, direction: LayoutDirection): Flow {
  const positions = computeDagrePositions(flow, direction);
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
        : kind === "probe"
          ? "Challenge assumptions and check for simpler abstractions."
          : kind === "gate"
            ? "Review upstream findings and decide the next transition."
            : undefined,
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
  return {
    ...flow,
    nodes: flow.nodes.filter((n) => n.id !== nodeId),
    edges: flow.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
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
      if (n.id !== nodeId || n.kind === "gate") return n;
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
