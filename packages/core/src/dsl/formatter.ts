import {
  applyNodeKindDefaults,
  DEFAULT_GATE_ACTIONS,
  isLlmNode,
  resolveEffectiveAccess,
  type Flow,
  type FlowEdge,
  type FlowGroup,
  type FlowNode,
  type InlineLens,
} from "../contracts/index.js";
import { autoGroupFlow, ungroupFlow } from "./group-ops.js";

export interface FormatFlowOptions {
  groupMode?: "preserve" | "group" | "ungroup";
}

function quoteSingle(val: string): string {
  const escaped = val
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function formatPromptLiteral(val: string): string {
  const canUseTriple =
    val.includes("\n") &&
    !val.endsWith("\n") &&
    !val.endsWith("\r") &&
    !val.includes('"""') &&
    !val.endsWith("\\");
  if (canUseTriple) {
    return `"""\n${val}\n"""`;
  }
  return quoteSingle(val);
}

function needsQuotes(val: string): boolean {
  return !/^[A-Za-z_][A-Za-z0-9_.:/-]*$/.test(val) || val.includes("->");
}

function formatAtom(val: string): string {
  return needsQuotes(val) ? quoteSingle(val) : val;
}

function formatList(items: string[]): string {
  return `[${items.map(formatAtom).join(", ")}]`;
}

function formatInlineLens(lens: InlineLens): string {
  const parts = ["lens", lens.id];
  if (lens.name !== lens.id) {
    parts.push(quoteSingle(lens.name));
  }
  if (lens.tags.length > 0) {
    parts.push(`tags=${formatList(lens.tags)}`);
  }
  if (lens.description) {
    parts.push(`desc=${quoteSingle(lens.description)}`);
  }
  parts.push(formatPromptLiteral(lens.prompt));
  return parts.join(" ");
}

function collapseFromRefs(
  refs: string | string[],
  groups: FlowGroup[]
): string {
  if (!Array.isArray(refs)) {
    return formatAtom(refs);
  }
  for (const group of groups) {
    if (
      group.nodeIds.length === refs.length &&
      group.nodeIds.every((id, idx) => id === refs[idx])
    ) {
      return formatAtom(group.id);
    }
  }
  return formatList(refs);
}

function formatNode(rawNode: FlowNode, groups: FlowGroup[], indent = ""): string {
  const node = applyNodeKindDefaults(rawNode);
  const parts = ["node", node.id, node.kind];

  if (node.name) parts.push(`name=${quoteSingle(node.name)}`);
  if (node.provider) parts.push(`provider=${formatAtom(node.provider)}`);
  if (node.model) parts.push(`model=${formatAtom(node.model)}`);

  const effectiveAccess = isLlmNode(node) ? resolveEffectiveAccess(node) : undefined;
  if (node.kind === "agent") {
    if (node.session_mode && node.session_mode !== "fresh") parts.push(`mode=${node.session_mode}`);
    if (effectiveAccess === "none") parts.push("access=none");
    else if (effectiveAccess === "readonly") parts.push("readonly");
  } else if (node.kind === "synthesize") {
    if (effectiveAccess === "readonly") parts.push("access=readonly");
    else if (effectiveAccess === "write") parts.push("readonly=false");
    if (node.output_schema && node.output_schema !== "SynthesizeResult" && typeof node.output_schema === "string") {
      parts.push(`schema=${node.output_schema}`);
    }
  } else if (node.kind === "check") {
    if (node.cmd && node.cmd.length > 0) parts.push(`cmd=${formatList(node.cmd)}`);
    if (node.sha256) parts.push(`sha256=${quoteSingle(node.sha256)}`);
  } else if (node.kind === "gate") {
    const actions = node.allowed_actions ?? DEFAULT_GATE_ACTIONS;
    const sameDefault =
      actions.length === DEFAULT_GATE_ACTIONS.length &&
      actions.every((a, i) => a === DEFAULT_GATE_ACTIONS[i]);
    if (!sameDefault) {
      parts.push(`actions=${formatList(actions)}`);
    }
    if (node.review_from) parts.push(`review=${formatAtom(node.review_from)}`);
  }

  if (node.kind !== "synthesize" && node.kind !== "gate" && node.output_schema && typeof node.output_schema === "string") {
    parts.push(`schema=${node.output_schema}`);
  }

  if (node.kind === "synthesize" && node.from) {
    parts.push(`from=${collapseFromRefs(node.from, groups)}`);
  } else if (node.session_from) {
    parts.push(`from=${collapseFromRefs(node.session_from, groups)}`);
  }

  if (node.lenses.length > 0) parts.push(`lenses=${formatList(node.lenses)}`);
  if (node.inject) parts.push(`inject=${quoteSingle(node.inject)}`);
  if (node.timeout_ms) parts.push(`timeout=${node.timeout_ms}`);
  if (node.pos) parts.push(`at=${node.pos.x},${node.pos.y}`);
  if (node.prompt) parts.push(formatPromptLiteral(node.prompt));

  return `${indent}${parts.join(" ")}`;
}

interface LogicalEdge {
  from: string;
  to: string;
  kind: "control" | "context";
  when?: string;
  max?: number;
  label?: string;
}

function edgeAttrSig(edge: Pick<LogicalEdge, "kind" | "when" | "max" | "label">): string {
  return JSON.stringify([edge.kind, edge.when ?? "", edge.max ?? null, edge.label ?? ""]);
}

function replaceGroupMembers(items: string[], groups: FlowGroup[]): string[] {
  let result = [...items];
  for (const group of groups) {
    if (group.nodeIds.length < 2) continue;
    const memberSet = new Set(group.nodeIds);
    const hasAll = group.nodeIds.every((id) => result.includes(id));
    if (!hasAll) continue;
    let inserted = false;
    const next: string[] = [];
    for (const item of result) {
      if (memberSet.has(item)) {
        if (!inserted) {
          next.push(group.id);
          inserted = true;
        }
      } else {
        next.push(item);
      }
    }
    result = next;
  }
  return result;
}

function foldEdgesForGroups(edges: FlowEdge[], groups: FlowGroup[]): LogicalEdge[] {
  const initial: LogicalEdge[] = edges.map((e) => ({
    from: e.from,
    to: e.to,
    kind: e.kind ?? "control",
    ...(e.when !== undefined ? { when: e.when } : {}),
    ...(e.max !== undefined ? { max: e.max } : {}),
    ...(e.label !== undefined ? { label: e.label } : {}),
  }));

  if (groups.length === 0) return initial;

  // Pass 1: fold targets sharing (from, attrs) into group ids
  const outBuckets: Array<{ from: string; attrs: LogicalEdge; targets: string[] }> = [];
  const outByKey = new Map<string, { from: string; attrs: LogicalEdge; targets: string[] }>();
  for (const e of initial) {
    const key = `${e.from}\0${edgeAttrSig(e)}`;
    const existing = outByKey.get(key);
    if (existing) {
      existing.targets.push(e.to);
    } else {
      const bucket = { from: e.from, attrs: e, targets: [e.to] };
      outByKey.set(key, bucket);
      outBuckets.push(bucket);
    }
  }
  const afterTargetFold: LogicalEdge[] = [];
  for (const bucket of outBuckets) {
    const foldedTargets = replaceGroupMembers(bucket.targets, groups);
    for (const to of foldedTargets) {
      afterTargetFold.push({ ...bucket.attrs, from: bucket.from, to });
    }
  }

  // Pass 2: fold sources sharing (to, attrs) into group ids
  const inBuckets: Array<{ to: string; attrs: LogicalEdge; sources: string[] }> = [];
  const inByKey = new Map<string, { to: string; attrs: LogicalEdge; sources: string[] }>();
  for (const e of afterTargetFold) {
    const key = `${e.to}\0${edgeAttrSig(e)}`;
    const existing = inByKey.get(key);
    if (existing) {
      existing.sources.push(e.from);
    } else {
      const bucket = { to: e.to, attrs: e, sources: [e.from] };
      inByKey.set(key, bucket);
      inBuckets.push(bucket);
    }
  }
  const afterSourceFold: LogicalEdge[] = [];
  for (const bucket of inBuckets) {
    const foldedSources = replaceGroupMembers(bucket.sources, groups);
    for (const from of foldedSources) {
      afterSourceFold.push({ ...bucket.attrs, from, to: bucket.to });
    }
  }

  return afterSourceFold;
}

function formatEdgeStatement(sources: string[], targets: string[], attrs: LogicalEdge): string {
  const sourceExpr = sources.length === 1 ? sources[0]! : `[${sources.join(", ")}]`;
  const targetExpr = targets.length === 1 ? targets[0]! : `[${targets.join(", ")}]`;
  const op = attrs.kind === "context" ? "~>" : "->";
  const parts = [`${sourceExpr} ${op} ${targetExpr}`];
  if (attrs.kind !== "context" && attrs.when) parts.push(`when=${quoteSingle(attrs.when)}`);
  if (attrs.kind !== "context" && attrs.max !== undefined) parts.push(`max=${attrs.max}`);
  if (attrs.label) parts.push(`label=${quoteSingle(attrs.label)}`);
  return parts.join(" ");
}

export function formatFlowScript(flow: Flow, options?: FormatFlowOptions): string {
  const effectiveFlow =
    options?.groupMode === "group"
      ? autoGroupFlow(flow)
      : options?.groupMode === "ungroup"
        ? ungroupFlow(flow)
        : flow;

  const lines: string[] = [];
  const headerName = effectiveFlow.name !== effectiveFlow.id ? ` ${quoteSingle(effectiveFlow.name)}` : "";
  lines.push(`flow ${effectiveFlow.id}${headerName}`);

  if (effectiveFlow.description) lines.push(`desc ${quoteSingle(effectiveFlow.description)}`);
  if (effectiveFlow.version && effectiveFlow.version !== "1") lines.push(`version ${formatAtom(effectiveFlow.version)}`);
  if (effectiveFlow.default_coding_provider) {
    lines.push(`coding_provider ${formatAtom(effectiveFlow.default_coding_provider)}`);
  }
  if (effectiveFlow.default_decision_provider) {
    lines.push(`decision_provider ${formatAtom(effectiveFlow.default_decision_provider)}`);
  }
  if (effectiveFlow.max_steps !== undefined && effectiveFlow.max_steps !== 50) {
    lines.push(`max_steps ${effectiveFlow.max_steps}`);
  }
  if (effectiveFlow.concurrency !== undefined && effectiveFlow.concurrency !== 4) {
    lines.push(`concurrency ${effectiveFlow.concurrency}`);
  }
  if (effectiveFlow.lenses && effectiveFlow.lenses.length > 0) {
    lines.push(`lenses ${formatList(effectiveFlow.lenses)}`);
  }

  if (effectiveFlow.inlineLenses && effectiveFlow.inlineLenses.length > 0) {
    lines.push("");
    for (const lens of effectiveFlow.inlineLenses) {
      lines.push(formatInlineLens(lens));
    }
  }

  const nodeMap = new Map(effectiveFlow.nodes.map((n) => [n.id, n]));
  const validGroups = (effectiveFlow.groups ?? []).filter(
    (g) => g.nodeIds.length > 0 && g.nodeIds.every((id) => nodeMap.has(id))
  );
  const groupByNodeId = new Map<string, FlowGroup>();
  for (const g of validGroups) {
    for (const nid of g.nodeIds) {
      if (!groupByNodeId.has(nid)) {
        groupByNodeId.set(nid, g);
      }
    }
  }

  lines.push("");
  const emittedGroups = new Set<string>();
  for (const node of effectiveFlow.nodes) {
    const owner = groupByNodeId.get(node.id);
    if (owner) {
      if (emittedGroups.has(owner.id)) continue;
      emittedGroups.add(owner.id);
      const groupTitle = owner.name ? ` ${quoteSingle(owner.name)}` : "";
      lines.push(`group ${owner.id}${groupTitle} {`);
      for (const nid of owner.nodeIds) {
        const member = nodeMap.get(nid);
        if (member) {
          lines.push(formatNode(member, validGroups, "  "));
        }
      }
      lines.push("}");
    } else {
      lines.push(formatNode(node, validGroups));
    }
  }

  if (effectiveFlow.edges.length > 0) {
    lines.push("");
    const logicalEdges = foldEdgesForGroups(effectiveFlow.edges, validGroups);

    const fanOutGroups: Array<{ from: string; targets: string[]; sample: LogicalEdge }> = [];
    const byOutKey = new Map<string, { from: string; targets: string[]; sample: LogicalEdge }>();
    for (const edge of logicalEdges) {
      const sig = `${edge.from}\0${edgeAttrSig(edge)}`;
      const existing = byOutKey.get(sig);
      if (existing) {
        existing.targets.push(edge.to);
      } else {
        const entry = { from: edge.from, targets: [edge.to], sample: edge };
        byOutKey.set(sig, entry);
        fanOutGroups.push(entry);
      }
    }

    // Merge contiguous single-target edges with identical (to, attrs) into fan-in `[a, b] -> to`
    const statements: Array<{ sources: string[]; targets: string[]; sample: LogicalEdge }> = [];
    for (const group of fanOutGroups) {
      const prev = statements[statements.length - 1];
      if (
        prev &&
        prev.targets.length === 1 &&
        group.targets.length === 1 &&
        prev.targets[0] === group.targets[0] &&
        edgeAttrSig(prev.sample) === edgeAttrSig(group.sample)
      ) {
        prev.sources.push(group.from);
      } else {
        statements.push({ sources: [group.from], targets: group.targets, sample: group.sample });
      }
    }

    for (const stmt of statements) {
      lines.push(formatEdgeStatement(stmt.sources, stmt.targets, stmt.sample));
    }
  }

  return lines.join("\n") + "\n";
}
