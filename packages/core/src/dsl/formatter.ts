import {
  applyNodeKindDefaults,
  DEFAULT_GATE_ACTIONS,
  resolveEffectiveAccess,
  type Flow,
  type FlowEdge,
  type FlowNode,
  type InlineLens,
} from "../contracts/index.js";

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

function formatNode(rawNode: FlowNode): string {
  const node = applyNodeKindDefaults(rawNode);
  const parts = ["node", node.id, node.kind];

  if (node.name) parts.push(`name=${quoteSingle(node.name)}`);
  if (node.provider) parts.push(`provider=${formatAtom(node.provider)}`);
  if (node.model) parts.push(`model=${formatAtom(node.model)}`);

  const effectiveAccess = node.kind === "gate" ? undefined : resolveEffectiveAccess(node);
  if (node.kind === "agent") {
    if (node.session_mode && node.session_mode !== "fresh") parts.push(`mode=${node.session_mode}`);
    if (effectiveAccess === "none") parts.push("access=none");
    else if (effectiveAccess === "readonly") parts.push("readonly");
  } else if (node.kind === "probe") {
    if (node.session_mode && node.session_mode !== "resume") parts.push(`mode=${node.session_mode}`);
    if (effectiveAccess === "none") parts.push("access=none");
    else if (effectiveAccess === "write") parts.push("readonly=false");
    if (node.allow_noop === false) parts.push("allow_noop=false");
  } else if (node.kind === "synthesize") {
    if (effectiveAccess === "readonly") parts.push("access=readonly");
    else if (effectiveAccess === "write") parts.push("readonly=false");
    if (node.output_schema && node.output_schema !== "SynthesizeResult" && typeof node.output_schema === "string") {
      parts.push(`schema=${node.output_schema}`);
    }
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
    const fromVal = Array.isArray(node.from) ? formatList(node.from) : formatAtom(node.from);
    parts.push(`from=${fromVal}`);
  } else if (node.session_from) {
    const fromVal = Array.isArray(node.session_from) ? formatList(node.session_from) : formatAtom(node.session_from);
    parts.push(`from=${fromVal}`);
  }

  if (node.lenses.length > 0) parts.push(`lenses=${formatList(node.lenses)}`);
  if (node.inject) parts.push(`inject=${quoteSingle(node.inject)}`);
  if (node.timeout_ms) parts.push(`timeout=${node.timeout_ms}`);
  if (node.pos) parts.push(`at=${node.pos.x},${node.pos.y}`);
  if (node.prompt) parts.push(formatPromptLiteral(node.prompt));

  return parts.join(" ");
}

function formatEdgeGroup(from: string, targets: string[], attrs: FlowEdge): string {
  const targetExpr = targets.length === 1 ? targets[0]! : `[${targets.join(", ")}]`;
  const op = attrs.kind === "context" ? "~>" : "->";
  const parts = [`${from} ${op} ${targetExpr}`];
  if (attrs.kind !== "context" && attrs.when) parts.push(`when=${quoteSingle(attrs.when)}`);
  if (attrs.kind !== "context" && attrs.max !== undefined) parts.push(`max=${attrs.max}`);
  if (attrs.label) parts.push(`label=${quoteSingle(attrs.label)}`);
  return parts.join(" ");
}

export function formatFlowScript(flow: Flow): string {
  const lines: string[] = [];
  const headerName = flow.name !== flow.id ? ` ${quoteSingle(flow.name)}` : "";
  lines.push(`flow ${flow.id}${headerName}`);

  if (flow.description) lines.push(`desc ${quoteSingle(flow.description)}`);
  if (flow.version && flow.version !== "1") lines.push(`version ${formatAtom(flow.version)}`);
  if (flow.default_coding_provider) lines.push(`coding_provider ${formatAtom(flow.default_coding_provider)}`);
  if (flow.default_decision_provider) lines.push(`decision_provider ${formatAtom(flow.default_decision_provider)}`);
  if (flow.max_steps !== undefined && flow.max_steps !== 50) lines.push(`max_steps ${flow.max_steps}`);
  if (flow.concurrency !== undefined && flow.concurrency !== 4) lines.push(`concurrency ${flow.concurrency}`);
  if (flow.lenses && flow.lenses.length > 0) lines.push(`lenses ${formatList(flow.lenses)}`);

  if (flow.inlineLenses && flow.inlineLenses.length > 0) {
    lines.push("");
    for (const lens of flow.inlineLenses) {
      lines.push(formatInlineLens(lens));
    }
  }

  lines.push("");
  for (const node of flow.nodes) {
    lines.push(formatNode(node));
  }

  if (flow.edges.length > 0) {
    lines.push("");
    const groups: Array<{ key: string; from: string; targets: string[]; sample: FlowEdge }> = [];
    const byKey = new Map<string, { key: string; from: string; targets: string[]; sample: FlowEdge }>();

    for (const edge of flow.edges) {
      const sig = JSON.stringify([edge.from, edge.kind ?? "control", edge.when ?? "", edge.max ?? null, edge.label ?? ""]);
      const existing = byKey.get(sig);
      if (existing) {
        existing.targets.push(edge.to);
      } else {
        const entry = { key: sig, from: edge.from, targets: [edge.to], sample: edge };
        byKey.set(sig, entry);
        groups.push(entry);
      }
    }

    for (const group of groups) {
      lines.push(formatEdgeGroup(group.from, group.targets, group.sample));
    }
  }

  return lines.join("\n") + "\n";
}
