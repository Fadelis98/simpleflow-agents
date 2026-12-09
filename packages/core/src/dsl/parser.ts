import {
  applyNodeKindDefaults,
  FlowNodeKindSchema,
  FlowSchema,
  GateActionSchema,
  NodeAccessSchema,
  SessionModeSchema,
  type Flow,
  type FlowEdge,
  type FlowGroup,
  type FlowNode,
  type InlineLens,
  type OutputSchemaRef,
} from "../contracts/index.js";
import { DslTokenStream } from "./token-stream.js";
import { FlowScriptSyntaxError, tokenizeFlowScript } from "./tokenizer.js";

function parseInlineLens(s: DslTokenStream): InlineLens {
  s.next(); // 'lens'
  const idTok = s.expectKind("ident", "lens id");
  let lensName = idTok.value;
  let tags: string[] = [];
  let description = "";
  let prompt = "";

  const nextTok = s.peek(1);
  if (s.peek().kind === "string" && nextTok.kind !== "newline" && nextTok.kind !== "eof") {
    const savedIdx = s.idx;
    const firstStr = s.next().value;
    let hasLaterString = false;
    while (!s.isLineEnd()) {
      if (s.peek().kind === "string") {
        hasLaterString = true;
        break;
      }
      if (s.peek().kind === "ident") {
        const k = s.next().value;
        if (s.peek().kind === "eq") {
          s.next();
          if (s.peek().kind === "lbracket") s.readStringList();
          else s.readValueToken();
        }
        if (k === "prompt") {
          hasLaterString = true;
          break;
        }
      } else {
        break;
      }
    }
    s.idx = savedIdx;
    if (hasLaterString) {
      lensName = firstStr;
      s.next();
    }
  }

  while (!s.isLineEnd()) {
    const t = s.peek();
    if (t.kind === "string") {
      prompt = s.next().value;
      continue;
    }
    if (t.kind === "ident") {
      const key = s.next().value;
      s.expectKind("eq", "'='");
      if (key === "name") lensName = s.readValueToken();
      else if (key === "tags") tags = s.readStringList();
      else if (key === "desc" || key === "description") description = s.readValueToken();
      else if (key === "prompt") prompt = s.readValueToken();
      else throw new FlowScriptSyntaxError(`Unknown lens attribute '${key}'.`, t.line, t.col);
      continue;
    }
    throw new FlowScriptSyntaxError(`Unexpected token '${t.value}' in lens.`, t.line, t.col);
  }

  s.expectLineEnd();
  return { id: idTok.value, name: lensName, tags, description, prompt };
}

function parseNode(s: DslTokenStream): FlowNode {
  s.next(); // 'node'
  const idTok = s.expectKind("ident", "node id");
  const kindTok = s.expectKind("ident", "node kind (agent|synthesize|gate|check)");
  const kindParsed = FlowNodeKindSchema.safeParse(kindTok.value);
  if (!kindParsed.success) {
    throw new FlowScriptSyntaxError(
      `Invalid node kind '${kindTok.value}'. Expected agent|synthesize|gate|check.`,
      kindTok.line,
      kindTok.col
    );
  }

  const node: FlowNode = { id: idTok.value, kind: kindParsed.data, lenses: [] };

  while (!s.isLineEnd()) {
    const t = s.peek();
    if (t.kind === "string") {
      node.prompt = s.next().value;
      continue;
    }
    if (t.kind === "ident") {
      const key = s.next().value;
      if (key === "readonly") {
        node.readonly = s.readBool(true);
        continue;
      }
      s.expectKind("eq", `'=' after '${key}'`);
      switch (key) {
        case "name":
          node.name = s.readValueToken();
          break;
        case "provider":
          node.provider = s.readValueToken();
          break;
        case "model":
          node.model = s.readValueToken();
          break;
        case "access": {
          const rawAccess = s.readValueToken();
          const parsedAccess = NodeAccessSchema.safeParse(rawAccess);
          if (!parsedAccess.success) {
            throw new FlowScriptSyntaxError(
              `Invalid node access '${rawAccess}'. Expected none|readonly|write.`,
              t.line,
              t.col
            );
          }
          node.access = parsedAccess.data;
          break;
        }
        case "mode":
        case "session_mode": {
          const rawMode = s.readValueToken();
          const parsedMode = SessionModeSchema.safeParse(rawMode);
          if (!parsedMode.success) {
            throw new FlowScriptSyntaxError(`Invalid session mode '${rawMode}'.`, t.line, t.col);
          }
          node.session_mode = parsedMode.data;
          break;
        }
        case "from": {
          const list = s.readStringList();
          const val = list.length === 1 ? list[0]! : list;
          if (node.kind === "synthesize") node.from = val;
          else node.session_from = val;
          break;
        }
        case "session_from": {
          const list = s.readStringList();
          node.session_from = list.length === 1 ? list[0]! : list;
          break;
        }
        case "review":
        case "review_from":
          node.review_from = s.readValueToken();
          break;
        case "lenses":
          node.lenses = s.readStringList();
          break;
        case "inject":
          node.inject = s.readValueToken();
          break;
        case "prompt":
          node.prompt = s.readValueToken();
          break;
        case "schema":
        case "output_schema": {
          const val = s.readValueToken();
          if (val !== "SynthesizeResult" && val !== "JsonObject") {
            throw new FlowScriptSyntaxError(
              `Unsupported output schema '${val}'. Expected SynthesizeResult or JsonObject.`,
              t.line,
              t.col
            );
          }
          node.output_schema = val as OutputSchemaRef;
          break;
        }
        case "timeout":
        case "timeout_ms":
          node.timeout_ms = Number(s.expectKind("number", "timeout milliseconds").value);
          break;
        case "cmd":
          node.cmd = s.readStringList();
          break;
        case "sha256":
          node.sha256 = s.readValueToken();
          break;
        case "actions":
        case "allowed_actions":
          node.allowed_actions = s.readStringList().map((a) => {
            const p = GateActionSchema.safeParse(a);
            if (!p.success) throw new FlowScriptSyntaxError(`Invalid gate action '${a}'.`, t.line, t.col);
            return p.data;
          });
          break;
        case "at": {
          const xTok = s.expectKind("number", "x coordinate");
          s.expectKind("comma", "','");
          const yTok = s.expectKind("number", "y coordinate");
          node.pos = { x: Number(xTok.value), y: Number(yTok.value) };
          break;
        }
        default:
          throw new FlowScriptSyntaxError(`Unknown node attribute '${key}'.`, t.line, t.col);
      }
      continue;
    }
    throw new FlowScriptSyntaxError(`Unexpected token '${t.value}' in node declaration.`, t.line, t.col);
  }

  s.expectLineEnd();
  return applyNodeKindDefaults(node);
}

function parseGroup(s: DslTokenStream): { group: FlowGroup; nodes: FlowNode[] } {
  const startTok = s.next(); // 'group'
  const idTok = s.expectKind("ident", "group id");
  let groupName: string | undefined;

  while (s.peek().kind !== "lbrace" && !s.isLineEnd()) {
    const t = s.peek();
    if (t.kind === "string" && groupName === undefined) {
      groupName = s.next().value;
      continue;
    }
    if (t.kind === "ident" && t.value === "name") {
      s.next();
      s.expectKind("eq", "'=' after 'name'");
      groupName = s.readValueToken();
      continue;
    }
    throw new FlowScriptSyntaxError(`Unexpected token '${t.value}' in group header.`, t.line, t.col);
  }

  s.expectKind("lbrace", "'{' to start group block");
  s.skipNewlines();

  const groupNodes: FlowNode[] = [];
  while (s.peek().kind !== "rbrace") {
    const tok = s.peek();
    if (tok.kind === "eof") {
      throw new FlowScriptSyntaxError(
        `Unterminated group block '${idTok.value}' (missing '}').`,
        startTok.line,
        startTok.col
      );
    }
    if (tok.kind === "ident" && tok.value === "node") {
      groupNodes.push(parseNode(s));
      s.skipNewlines();
      continue;
    }
    throw new FlowScriptSyntaxError(
      `Only 'node' declarations are allowed inside group '${idTok.value}', got '${tok.value || tok.kind}'.`,
      tok.line,
      tok.col
    );
  }

  s.expectKind("rbrace", "'}'");
  s.expectLineEnd();

  if (groupNodes.length === 0) {
    throw new FlowScriptSyntaxError(
      `Group '${idTok.value}' must contain at least one node.`,
      idTok.line,
      idTok.col
    );
  }

  return {
    group: {
      id: idTok.value,
      ...(groupName ? { name: groupName } : {}),
      nodeIds: groupNodes.map((n) => n.id),
    },
    nodes: groupNodes,
  };
}

function expandGroupRefs(refs: string | string[] | undefined, groupMap: Map<string, string[]>): string | string[] | undefined {
  if (refs === undefined) return undefined;
  const list = Array.isArray(refs) ? refs : [refs];
  const expanded: string[] = [];
  const seen = new Set<string>();
  for (const ref of list) {
    const targets = groupMap.get(ref) ?? [ref];
    for (const target of targets) {
      if (!seen.has(target)) {
        seen.add(target);
        expanded.push(target);
      }
    }
  }
  if (!Array.isArray(refs) && expanded.length === 1) {
    return expanded[0];
  }
  return expanded;
}

function parseEdgeChain(
  s: DslTokenStream
): Array<{ from: string; to: string; kind: "control" | "context"; when?: string; label?: string; max?: number }> {
  const chain: string[][] = [s.readEndpoint()];
  const hopKinds: Array<"control" | "context"> = [];
  while (s.peek().kind === "arrow" || s.peek().kind === "context_arrow") {
    const tok = s.next();
    hopKinds.push(tok.kind === "context_arrow" ? "context" : "control");
    chain.push(s.readEndpoint());
  }
  if (chain.length < 2) {
    const tok = s.peek();
    throw new FlowScriptSyntaxError(
      `Expected '->', '~>', or statement keyword, got '${tok.value || tok.kind}'.`,
      tok.line,
      tok.col
    );
  }

  let when: string | undefined;
  let label: string | undefined;
  let max: number | undefined;
  let attrLine = s.peek().line;
  let attrCol = s.peek().col;

  while (!s.isLineEnd()) {
    const t = s.peek();
    if (t.kind !== "ident") {
      throw new FlowScriptSyntaxError(`Unexpected token '${t.value}' on edge statement.`, t.line, t.col);
    }
    attrLine = t.line;
    attrCol = t.col;
    const key = s.next().value;
    s.expectKind("eq", `'=' after '${key}'`);
    if (key === "when") when = s.expectKind("string", "when expression string").value;
    else if (key === "label") label = s.expectKind("string", "label string").value;
    else if (key === "max") max = Number(s.expectKind("number", "positive integer").value);
    else throw new FlowScriptSyntaxError(`Unknown edge attribute '${key}'.`, t.line, t.col);
  }

  s.expectLineEnd();

  const finalKind = hopKinds[hopKinds.length - 1]!;
  if (finalKind === "context" && (when !== undefined || max !== undefined)) {
    throw new FlowScriptSyntaxError(
      "Context edge ('~>') cannot specify 'when' or 'max'.",
      attrLine,
      attrCol
    );
  }

  const edges: Array<{ from: string; to: string; kind: "control" | "context"; when?: string; label?: string; max?: number }> = [];
  for (let h = 0; h < chain.length - 1; h += 1) {
    const sources = chain[h]!;
    const targets = chain[h + 1]!;
    const kind = hopKinds[h]!;
    const isFinalHop = h === chain.length - 2;
    for (const from of sources) {
      for (const to of targets) {
        edges.push({
          from,
          to,
          kind,
          ...(isFinalHop && when !== undefined ? { when } : {}),
          ...(isFinalHop && label !== undefined ? { label } : {}),
          ...(isFinalHop && max !== undefined ? { max } : {}),
        });
      }
    }
  }
  return edges;
}

export function parseFlowScript(source: string): Flow {
  const s = new DslTokenStream(tokenizeFlowScript(source));
  s.skipNewlines();

  if (s.peek().kind !== "ident" || s.peek().value !== "flow") {
    const tok = s.peek();
    throw new FlowScriptSyntaxError("Flow script must begin with `flow <id> [\"<name>\"]`.", tok.line, tok.col);
  }
  s.next();
  const id = s.expectKind("ident", "flow id").value;
  const name = s.peek().kind === "string" ? s.next().value : id;
  s.expectLineEnd();

  let description = "";
  let version = "1";
  let defaultCodingProvider: string | undefined;
  let defaultDecisionProvider: string | undefined;
  let maxSteps = 50;
  let concurrency = 4;
  const flowLenses: string[] = [];
  const inlineLenses: InlineLens[] = [];
  const groups: FlowGroup[] = [];
  const nodes: FlowNode[] = [];
  const rawEdges: Array<{ from: string; to: string; kind: "control" | "context"; when?: string; label?: string; max?: number }> = [];

  while (s.peek().kind !== "eof") {
    s.skipNewlines();
    const tok = s.peek();
    if (tok.kind === "eof") break;

    if (tok.kind === "ident" && (tok.value === "desc" || tok.value === "description")) {
      s.next();
      if (s.peek().kind === "eq") s.next();
      description = s.expectKind("string", "description string").value;
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "version") {
      s.next();
      if (s.peek().kind === "eq") s.next();
      version = s.readValueToken();
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "coding_provider") {
      s.next();
      if (s.peek().kind === "eq") s.next();
      defaultCodingProvider = s.readValueToken();
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "decision_provider") {
      s.next();
      if (s.peek().kind === "eq") s.next();
      defaultDecisionProvider = s.readValueToken();
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "lenses") {
      s.next();
      if (s.peek().kind === "eq") s.next();
      flowLenses.push(...s.readStringList());
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "max_steps") {
      s.next();
      if (s.peek().kind === "eq") s.next();
      maxSteps = Number(s.expectKind("number", "integer").value);
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "concurrency") {
      s.next();
      if (s.peek().kind === "eq") s.next();
      concurrency = Number(s.expectKind("number", "integer").value);
      s.expectLineEnd();
    } else if (tok.kind === "ident" && tok.value === "lens") {
      inlineLenses.push(parseInlineLens(s));
    } else if (tok.kind === "ident" && tok.value === "group") {
      const parsedGroup = parseGroup(s);
      groups.push(parsedGroup.group);
      nodes.push(...parsedGroup.nodes);
    } else if (tok.kind === "ident" && tok.value === "node") {
      nodes.push(parseNode(s));
    } else {
      rawEdges.push(...parseEdgeChain(s));
    }
  }

  const groupMap = new Map<string, string[]>(groups.map((g) => [g.id, g.nodeIds]));

  const expandedNodes: FlowNode[] =
    groupMap.size === 0
      ? nodes
      : nodes.map((node) => ({
          ...node,
          ...(node.from !== undefined ? { from: expandGroupRefs(node.from, groupMap) } : {}),
          ...(node.session_from !== undefined
            ? { session_from: expandGroupRefs(node.session_from, groupMap) }
            : {}),
        }));

  const expandedRawEdges: typeof rawEdges = [];
  for (const edge of rawEdges) {
    const sources = groupMap.get(edge.from) ?? [edge.from];
    const targets = groupMap.get(edge.to) ?? [edge.to];
    for (const from of sources) {
      for (const to of targets) {
        expandedRawEdges.push({ ...edge, from, to });
      }
    }
  }

  const pairCounts = new Map<string, number>();
  const edges: FlowEdge[] = expandedRawEdges.map((edge) => {
    const op = edge.kind === "context" ? "~>" : "->";
    const baseId = `${edge.from}${op}${edge.to}`;
    const count = (pairCounts.get(baseId) ?? 0) + 1;
    pairCounts.set(baseId, count);
    return {
      id: count === 1 ? baseId : `${baseId}#${count}`,
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      ...(edge.when !== undefined ? { when: edge.when } : {}),
      ...(edge.label !== undefined ? { label: edge.label } : {}),
      ...(edge.max !== undefined ? { max: edge.max } : {}),
    };
  });

  const parsed = FlowSchema.safeParse({
    id,
    name,
    description,
    version,
    default_coding_provider: defaultCodingProvider,
    default_decision_provider: defaultDecisionProvider,
    max_steps: maxSteps,
    concurrency,
    lenses: flowLenses,
    inlineLenses,
    groups,
    nodes: expandedNodes,
    edges,
    rawScript: source,
  });
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new FlowScriptSyntaxError(msg, 1, 1);
  }
  return parsed.data;
}
