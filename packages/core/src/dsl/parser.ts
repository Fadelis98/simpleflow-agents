import {
  applyNodeKindDefaults,
  FlowNodeKindSchema,
  FlowSchema,
  GateActionSchema,
  NodeAccessSchema,
  SessionModeSchema,
  type Flow,
  type FlowEdge,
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
  const kindTok = s.expectKind("ident", "node kind (agent|probe|synthesize|gate)");
  const kindParsed = FlowNodeKindSchema.safeParse(kindTok.value);
  if (!kindParsed.success) {
    throw new FlowScriptSyntaxError(
      `Invalid node kind '${kindTok.value}'. Expected agent|probe|synthesize|gate.`,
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
      if (key === "allow_noop") {
        node.allow_noop = s.readBool(true);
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
    } else if (tok.kind === "ident" && tok.value === "node") {
      nodes.push(parseNode(s));
    } else {
      rawEdges.push(...parseEdgeChain(s));
    }
  }

  const pairCounts = new Map<string, number>();
  const edges: FlowEdge[] = rawEdges.map((edge) => {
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
    nodes,
    edges,
    rawScript: source,
  });
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new FlowScriptSyntaxError(msg, 1, 1);
  }
  return parsed.data;
}
