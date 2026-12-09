import {
  isControlEdge,
  resolveEffectiveAccess,
  type Flow,
  type FlowEdge,
  type FlowNode,
  type StepOverride,
} from "../contracts/index.js";

function effectiveAccess(node: FlowNode, stepOverrides?: Record<string, StepOverride>): string | undefined {
  if (node.kind === "gate" || node.kind === "check") return undefined;
  try {
    return resolveEffectiveAccess(node, stepOverrides?.[node.id]);
  } catch {
    return undefined;
  }
}

function describeNode(node: FlowNode): string {
  return node.name && node.name !== node.id ? `'${node.id}' (${node.name})` : `'${node.id}'`;
}

/**
 * Finds concurrent access=write target nodes fed directly from `producerNodeId`
 * (or across 1 intermediate gate hop) under the same condition group.
 */
export function findParallelWriteTargets(
  flow: Flow,
  producerNodeId: string,
  stepOverrides?: Record<string, StepOverride>
): FlowNode[] {
  const nodeMap = new Map(flow.nodes.map((n) => [n.id, n]));
  const directEdges = flow.edges.filter((e) => isControlEdge(e) && e.from === producerNodeId);
  const candidateGroups: FlowEdge[][] = [];

  const groupEdgesByWhen = (edges: FlowEdge[]): FlowEdge[][] => {
    const map = new Map<string, FlowEdge[]>();
    for (const edge of edges) {
      const key = (edge.when ?? "").trim();
      const arr = map.get(key) ?? [];
      arr.push(edge);
      map.set(key, arr);
    }
    return [...map.values()];
  };

  candidateGroups.push(...groupEdgesByWhen(directEdges));

  // 1-gate-hop: producer -> gate -> [w1, w2, ...]
  for (const edge of directEdges) {
    const nextNode = nodeMap.get(edge.to);
    if (nextNode?.kind !== "gate") continue;
    const afterGate = flow.edges.filter((e) => isControlEdge(e) && e.from === nextNode.id);
    candidateGroups.push(...groupEdgesByWhen(afterGate));
  }

  const found = new Map<string, FlowNode>();
  for (const group of candidateGroups) {
    const writeTargets = group
      .map((e) => nodeMap.get(e.to))
      .filter((n): n is FlowNode => Boolean(n && n.id !== producerNodeId && effectiveAccess(n, stepOverrides) === "write"));
    const unique = new Map(writeTargets.map((n) => [n.id, n]));
    if (unique.size >= 2) {
      for (const [id, node] of unique) {
        found.set(id, node);
      }
    }
  }

  return [...found.values()];
}

export function buildParallelWriteConstraints(opts: {
  flow: Flow;
  node: FlowNode;
  batchNodes?: FlowNode[];
  stepOverrides?: Record<string, StepOverride>;
}): string[] {
  const { flow, node, batchNodes, stepOverrides } = opts;
  const constraints: string[] = [];

  // 1. Upstream coordinator contract: producer feeds >=2 concurrent write nodes
  const fanoutWrites = findParallelWriteTargets(flow, node.id, stepOverrides);
  if (fanoutWrites.length >= 2) {
    const targetsList = fanoutWrites.map(describeNode).join(", ");
    if (node.kind === "synthesize") {
      constraints.push(
        `PARALLEL WRITE FAN-OUT COORDINATOR: Your output feeds concurrent write nodes in the same workspace: ${targetsList}. While preserving valid JSON output, explicitly include non-overlapping Owned Paths keyed by node ID in 'summary' / finding details, and note any shared files to defer to a single downstream step.`
      );
    } else {
      constraints.push(
        `PARALLEL WRITE FAN-OUT COORDINATOR: Your output feeds concurrent write nodes in the same workspace: ${targetsList}. You MUST include an explicit, non-overlapping file/directory ownership split keyed by node ID (Owned Paths for each worker) and list shared files (e.g. lockfiles, barrel exports, root configs) to defer until after convergence.`
      );
    }
  }

  // 2. Concurrent write siblings awareness: this write node runs alongside other write nodes in the same batch
  if (
    batchNodes &&
    batchNodes.length > 1 &&
    effectiveAccess(node, stepOverrides) === "write"
  ) {
    const siblings = batchNodes.filter(
      (other) => other.id !== node.id && effectiveAccess(other, stepOverrides) === "write"
    );
    if (siblings.length > 0) {
      const siblingList = siblings.map(describeNode).join(", ");
      constraints.push(
        `CONCURRENT WRITE SIBLINGS: You are executing in parallel in the same workspace alongside other write node(s): ${siblingList}. Stay strictly inside the Owned Paths assigned to '${node.id}' (from upstream context or your prompt); do NOT revert, reformat, or clean up unfamiliar uncommitted changes from siblings; avoid repo-wide mutating commands (git checkout/reset/commit, git add -A, package installs); leave shared-file edits and full-repo verification to downstream convergence steps, and report any blocked shared-file changes in your output.`
      );
    }
  }

  return constraints;
}
