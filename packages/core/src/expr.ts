/**
 * Safe, deterministic expression parser and evaluator (zero dynamic code execution).
 */

export type ExprContext = Record<string, unknown>;

type TokenType =
  | "ident"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "op"
  | "punct"
  | "eof";

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

type ExprNode =
  | { kind: "literal"; value: unknown }
  | { kind: "ident"; name: string }
  | { kind: "array"; items: ExprNode[] }
  | { kind: "member"; object: ExprNode; prop: string }
  | { kind: "index"; object: ExprNode; index: ExprNode }
  | { kind: "call"; callee: string; args: ExprNode[] }
  | { kind: "unary"; op: "!" | "-"; arg: ExprNode }
  | { kind: "binary"; op: string; left: ExprNode; right: ExprNode };

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_EXPR_LENGTH = 2048;

export class ExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExpressionError";
  }
}

function tokenize(source: string): Token[] {
  if (source.length > MAX_EXPR_LENGTH) {
    throw new ExpressionError(`Expression exceeds max length (${MAX_EXPR_LENGTH}).`);
  }
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (two === "&&" || two === "||" || two === "==" || two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ type: "op", value: two, pos: i });
      i += 2;
      continue;
    }

    if ("!<>-".includes(ch)) {
      tokens.push({ type: "op", value: ch, pos: i });
      i += 1;
      continue;
    }

    if (".()[],".includes(ch)) {
      tokens.push({ type: "punct", value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let buf = "";
      let closed = false;
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\") {
          const next = source[i + 1];
          if (next === undefined) break;
          buf += next === "n" ? "\n" : next === "t" ? "\t" : next;
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        buf += c;
        i += 1;
      }
      if (!closed) {
        throw new ExpressionError(`Unterminated string literal at position ${start}.`);
      }
      tokens.push({ type: "string", value: buf, pos: start });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < source.length && /[0-9.]/.test(source[i]!)) {
        i += 1;
      }
      const raw = source.slice(start, i);
      if (!/^\d+(?:\.\d+)?$/.test(raw)) {
        throw new ExpressionError(`Invalid number literal '${raw}' at position ${start}.`);
      }
      tokens.push({ type: "number", value: raw, pos: start });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_-]/.test(source[i]!)) {
        i += 1;
      }
      const word = source.slice(start, i);
      if (word === "true" || word === "false") {
        tokens.push({ type: "boolean", value: word, pos: start });
      } else if (word === "null") {
        tokens.push({ type: "null", value: word, pos: start });
      } else if (word === "in" || word === "contains") {
        tokens.push({ type: "op", value: word, pos: start });
      } else {
        tokens.push({ type: "ident", value: word, pos: start });
      }
      continue;
    }

    throw new ExpressionError(`Unexpected character '${ch}' at position ${i}.`);
  }

  tokens.push({ type: "eof", value: "", pos: source.length });
  return tokens;
}

class Parser {
  private idx = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.idx] ?? { type: "eof", value: "", pos: -1 };
  }

  private next(): Token {
    const tok = this.peek();
    this.idx += 1;
    return tok;
  }

  private match(type: TokenType, value?: string): boolean {
    const tok = this.peek();
    if (tok.type !== type) return false;
    if (value !== undefined && tok.value !== value) return false;
    this.idx += 1;
    return true;
  }

  parse(): ExprNode {
    const expr = this.parseOr();
    if (this.peek().type !== "eof") {
      throw new ExpressionError(`Unexpected token '${this.peek().value}' at position ${this.peek().pos}.`);
    }
    return expr;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.match("op", "||")) {
      left = { kind: "binary", op: "||", left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.match("op", "&&")) {
      left = { kind: "binary", op: "&&", left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (this.peek().type === "op" && (this.peek().value === "==" || this.peek().value === "!=")) {
      const op = this.next().value;
      left = { kind: "binary", op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseUnary();
    while (
      this.peek().type === "op" &&
      ["<", "<=", ">", ">=", "in", "contains"].includes(this.peek().value)
    ) {
      const op = this.next().value;
      left = { kind: "binary", op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.match("op", "!")) {
      return { kind: "unary", op: "!", arg: this.parseUnary() };
    }
    if (this.match("op", "-")) {
      return { kind: "unary", op: "-", arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprNode {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match("punct", ".")) {
        const tok = this.peek();
        if (tok.type !== "ident" && tok.type !== "boolean" && tok.type !== "null") {
          throw new ExpressionError(`Expected property name after '.' at position ${tok.pos}.`);
        }
        this.next();
        expr = { kind: "member", object: expr, prop: tok.value };
      } else if (this.match("punct", "[")) {
        const index = this.parseOr();
        if (!this.match("punct", "]")) {
          throw new ExpressionError(`Expected ']' at position ${this.peek().pos}.`);
        }
        expr = { kind: "index", object: expr, index };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    if (tok.type === "string") {
      this.next();
      return { kind: "literal", value: tok.value };
    }
    if (tok.type === "number") {
      this.next();
      return { kind: "literal", value: Number(tok.value) };
    }
    if (tok.type === "boolean") {
      this.next();
      return { kind: "literal", value: tok.value === "true" };
    }
    if (tok.type === "null") {
      this.next();
      return { kind: "literal", value: null };
    }
    if (this.match("punct", "(")) {
      const inner = this.parseOr();
      if (!this.match("punct", ")")) {
        throw new ExpressionError(`Expected ')' at position ${this.peek().pos}.`);
      }
      return inner;
    }
    if (this.match("punct", "[")) {
      const items: ExprNode[] = [];
      if (!this.match("punct", "]")) {
        do {
          items.push(this.parseOr());
        } while (this.match("punct", ","));
        if (!this.match("punct", "]")) {
          throw new ExpressionError(`Expected ']' at position ${this.peek().pos}.`);
        }
      }
      return { kind: "array", items };
    }
    if (tok.type === "ident") {
      this.next();
      if (this.match("punct", "(")) {
        const args: ExprNode[] = [];
        if (!this.match("punct", ")")) {
          do {
            args.push(this.parseOr());
          } while (this.match("punct", ","));
          if (!this.match("punct", ")")) {
            throw new ExpressionError(`Expected ')' after function args at position ${this.peek().pos}.`);
          }
        }
        return { kind: "call", callee: tok.value, args };
      }
      return { kind: "ident", name: tok.value };
    }

    throw new ExpressionError(`Unexpected token '${tok.value || "EOF"}' at position ${tok.pos}.`);
  }
}

function safeGet(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined || FORBIDDEN_KEYS.has(key)) {
    return undefined;
  }
  if (Array.isArray(obj)) {
    const idx = Number(key);
    return Number.isInteger(idx) && idx >= 0 && idx < obj.length ? obj[idx] : undefined;
  }
  if (typeof obj === "object") {
    const rec = obj as Record<string, unknown>;
    return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
  }
  return undefined;
}

function evalHelper(callee: string, args: unknown[]): unknown {
  switch (callee) {
    case "len": {
      const target = args[0];
      if (typeof target === "string" || Array.isArray(target)) return target.length;
      if (target && typeof target === "object") return Object.keys(target).length;
      return 0;
    }
    case "exists":
      return args[0] !== undefined && args[0] !== null;
    case "lower":
      return typeof args[0] === "string" ? args[0].toLowerCase() : String(args[0] ?? "").toLowerCase();
    case "includes": {
      const haystack = args[0];
      const needle = args[1];
      if (Array.isArray(haystack)) return haystack.includes(needle);
      if (typeof haystack === "string") return haystack.includes(String(needle ?? ""));
      return false;
    }
    default:
      throw new ExpressionError(`Unsupported function '${callee}' in expression.`);
  }
}

function evalNode(node: ExprNode, ctx: ExprContext): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "ident":
      return safeGet(ctx, node.name);
    case "array":
      return node.items.map((item) => evalNode(item, ctx));
    case "member":
      return safeGet(evalNode(node.object, ctx), node.prop);
    case "index": {
      const obj = evalNode(node.object, ctx);
      const idx = evalNode(node.index, ctx);
      if (typeof idx === "string" || typeof idx === "number") {
        return safeGet(obj, String(idx));
      }
      return undefined;
    }
    case "call":
      return evalHelper(node.callee, node.args.map((a) => evalNode(a, ctx)));
    case "unary": {
      const v = evalNode(node.arg, ctx);
      return node.op === "!" ? !Boolean(v) : -Number(v);
    }
    case "binary": {
      if (node.op === "&&") {
        const l = evalNode(node.left, ctx);
        return l ? evalNode(node.right, ctx) : l;
      }
      if (node.op === "||") {
        const l = evalNode(node.left, ctx);
        return l ? l : evalNode(node.right, ctx);
      }
      const left = evalNode(node.left, ctx);
      const right = evalNode(node.right, ctx);
      switch (node.op) {
        case "==":
          return left === right;
        case "!=":
          return left !== right;
        case "<":
          return Number(left) < Number(right);
        case "<=":
          return Number(left) <= Number(right);
        case ">":
          return Number(left) > Number(right);
        case ">=":
          return Number(left) >= Number(right);
        case "in":
          if (Array.isArray(right)) return right.includes(left);
          if (typeof right === "string") return right.includes(String(left ?? ""));
          return false;
        case "contains":
          if (Array.isArray(left)) return left.includes(right);
          if (typeof left === "string") return left.includes(String(right ?? ""));
          return false;
        default:
          throw new ExpressionError(`Unsupported operator '${node.op}'.`);
      }
    }
  }
}

export function parseExpression(source: string): ExprNode {
  const tokens = tokenize(source.trim());
  return new Parser(tokens).parse();
}

export function validateExpression(source: string): { ok: true } | { ok: false; error: string } {
  try {
    parseExpression(source);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function evaluateExpression(source: string, ctx: ExprContext): unknown {
  const ast = parseExpression(source);
  return evalNode(ast, ctx);
}

export function evaluateCondition(source: string, ctx: ExprContext): boolean {
  return Boolean(evaluateExpression(source, ctx));
}

function collectMemberRefs(node: ExprNode, rootIdent: string, refs: Set<string>): void {
  switch (node.kind) {
    case "literal":
    case "ident":
      return;
    case "array":
      for (const item of node.items) collectMemberRefs(item, rootIdent, refs);
      return;
    case "member":
      if (node.object.kind === "ident" && node.object.name === rootIdent) {
        refs.add(node.prop);
      } else {
        collectMemberRefs(node.object, rootIdent, refs);
      }
      return;
    case "index":
      if (
        node.object.kind === "ident" &&
        node.object.name === rootIdent &&
        node.index.kind === "literal" &&
        typeof node.index.value === "string"
      ) {
        refs.add(node.index.value);
      } else {
        collectMemberRefs(node.object, rootIdent, refs);
        collectMemberRefs(node.index, rootIdent, refs);
      }
      return;
    case "call":
      for (const arg of node.args) collectMemberRefs(arg, rootIdent, refs);
      return;
    case "unary":
      collectMemberRefs(node.arg, rootIdent, refs);
      return;
    case "binary":
      collectMemberRefs(node.left, rootIdent, refs);
      collectMemberRefs(node.right, rootIdent, refs);
      return;
  }
}

export function extractExpressionMemberRefs(source: string, rootIdent: string): string[] {
  const ast = parseExpression(source);
  const refs = new Set<string>();
  collectMemberRefs(ast, rootIdent, refs);
  return [...refs];
}
