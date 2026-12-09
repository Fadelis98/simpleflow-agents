import {
  isContextEdge,
  isControlEdge,
  validateNodeAccessConflict,
  type Flow,
  type FlowNode,
  type Lens,
} from "../contracts/index.js";
import { extractExpressionMemberRefs, validateExpression } from "../expr.js";
import {
  canReachViaControl,
  detectFlowWarnings,
  type FlowValidationWarning,
} from "./disconnect-warnings.js";

export type FlowValidationResult =
  | { ok: true; warnings: FlowValidationWarning[] }
  | { ok: false; errors: string[]; warnings: FlowValidationWarning[] };

export function validateFlowGraph(flow: Flow, externalLenses?: Lens[]): FlowValidationResult {
  const errors: string[] = [];

  if (flow.nodes.length === 0) {
    errors.push(`Flow '${flow.id}' must define at least one node.`);
  }

  const nodeIds = new Set<string>();
  const nodeMap = new Map<string, FlowNode>();
  for (const node of flow.nodes) {
    if (nodeIds.has(node.id)) {
      errors.push(`Duplicate node id '${node.id}'.`);
    }
    nodeIds.add(node.id);
    nodeMap.set(node.id, node);
  }

  const groupIds = new Set<string>();
  const nodeGroupOwner = new Map<string, string>();
  for (const group of flow.groups ?? []) {
    if (groupIds.has(group.id)) {
      errors.push(`Duplicate group id '${group.id}'.`);
    }
    if (nodeIds.has(group.id)) {
      errors.push(`Group id '${group.id}' collides with a node id.`);
    }
    groupIds.add(group.id);

    for (const nid of group.nodeIds) {
      if (!nodeIds.has(nid)) {
        errors.push(`Group '${group.id}' references unknown node '${nid}'.`);
      } else {
        const existingOwner = nodeGroupOwner.get(nid);
        if (existingOwner && existingOwner !== group.id) {
          errors.push(`Node '${nid}' belongs to multiple groups ('${existingOwner}' and '${group.id}').`);
        }
        nodeGroupOwner.set(nid, group.id);
      }
    }
  }

  const knownLenses = externalLenses
    ? new Set<string>([...externalLenses.map((l) => l.id), ...flow.inlineLenses.map((l) => l.id)])
    : null;

  if (knownLenses) {
    for (const lid of flow.lenses) {
      if (!knownLenses.has(lid)) {
        errors.push(`Flow '${flow.id}' references unknown default lens '${lid}'.`);
      }
    }
  }

  const controlAdj = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!isControlEdge(edge)) continue;
    const list = controlAdj.get(edge.from) ?? [];
    list.push(edge.to);
    controlAdj.set(edge.from, list);
  }

  for (const node of flow.nodes) {
    const accessErr = validateNodeAccessConflict(node);
    if (accessErr) {
      errors.push(accessErr);
    }

    if (node.kind === "agent" && (!node.prompt || !node.prompt.trim())) {
      errors.push(`Node '${node.id}' (${node.kind}) must specify a non-empty prompt.`);
    }

    const sessionFromList = node.session_from
      ? Array.isArray(node.session_from)
        ? node.session_from
        : [node.session_from]
      : [];

    if (node.session_mode === "fork" && sessionFromList.length === 0) {
      errors.push(
        `Node '${node.id}' uses mode=fork without 'from=<step_id>'. Fork requires an explicit upstream session source.`
      );
    }

    if (
      node.session_mode === "resume" &&
      sessionFromList.length === 0 &&
      !canReachViaControl(controlAdj, node.id, node.id)
    ) {
      errors.push(
        `Node '${node.id}' uses mode=resume without 'from=<step_id>' and is not part of a control-flow loop. Specify 'from=<step_id>' or use mode=fresh.`
      );
    }

    if (sessionFromList.length > 0) {
      for (const ref of sessionFromList) {
        if (!nodeIds.has(ref)) {
          errors.push(`Node '${node.id}' session_from references unknown node '${ref}'.`);
        }
      }
    }

    if (node.from) {
      const refs = Array.isArray(node.from) ? node.from : [node.from];
      for (const ref of refs) {
        if (!nodeIds.has(ref)) {
          errors.push(`Node '${node.id}' from references unknown node '${ref}'.`);
        }
      }
    }

    if (node.review_from && !nodeIds.has(node.review_from)) {
      errors.push(`Node '${node.id}' review_from references unknown node '${node.review_from}'.`);
    }

    if (knownLenses) {
      for (const lid of node.lenses ?? []) {
        if (!knownLenses.has(lid)) {
          errors.push(`Node '${node.id}' references unknown lens '${lid}'.`);
        }
      }
    }
    if (node.kind === "check") {
      if (!node.cmd || node.cmd.length === 0) {
        errors.push(`Check node '${node.id}' must specify a non-empty 'cmd' array.`);
      }
      if (node.sha256 !== undefined && !/^[a-fA-F0-9]{64}$/.test(node.sha256)) {
        errors.push(`Check node '${node.id}' has invalid 'sha256' (expected 64 hex characters).`);
      }
    }
  }

  const seenEdgeIds = new Set<string>();
  for (const edge of flow.edges) {
    if (seenEdgeIds.has(edge.id)) {
      errors.push(`Duplicate edge id '${edge.id}'.`);
    }
    seenEdgeIds.add(edge.id);

    if (!nodeIds.has(edge.from)) {
      errors.push(`Edge '${edge.id}' source '${edge.from}' does not exist.`);
    }
    if (!nodeIds.has(edge.to)) {
      errors.push(`Edge '${edge.id}' target '${edge.to}' does not exist.`);
    }

    if (isContextEdge(edge)) {
      if (edge.from === edge.to) {
        errors.push(`Context edge '${edge.id}' cannot target itself.`);
      }
      const targetNode = nodeMap.get(edge.to);
      if (targetNode?.kind === "gate" || targetNode?.kind === "check") {
        errors.push(`Context edge '${edge.id}' cannot target ${targetNode.kind} node '${edge.to}'.`);
      }
      if (edge.when !== undefined) {
        errors.push(`Context edge '${edge.id}' cannot specify 'when'.`);
      }
      if (edge.max !== undefined) {
        errors.push(`Context edge '${edge.id}' cannot specify 'max'.`);
      }
    } else if (edge.when) {
      const res = validateExpression(edge.when);
      if (!res.ok) {
        errors.push(`Edge '${edge.id}' invalid 'when' expression: ${res.error}`);
      } else {
        for (const visitNodeId of extractExpressionMemberRefs(edge.when, "visits")) {
          if (!nodeIds.has(visitNodeId)) {
            errors.push(
              `Edge '${edge.id}' 'when' expression references unknown node 'visits.${visitNodeId}' (not declared in flow.nodes).`
            );
          }
        }
      }
    }
  }

  const warnings = detectFlowWarnings(flow);
  return errors.length === 0 ? { ok: true, warnings } : { ok: false, errors, warnings };
}
