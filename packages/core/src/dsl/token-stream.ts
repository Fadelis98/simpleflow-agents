import { FlowScriptSyntaxError, type DslToken, type DslTokenKind } from "./tokenizer.js";

export class DslTokenStream {
  idx = 0;

  constructor(private readonly tokens: DslToken[]) {}

  peek(offset = 0): DslToken {
    return this.tokens[this.idx + offset] ?? this.tokens[this.tokens.length - 1]!;
  }

  next(): DslToken {
    const tok = this.peek();
    if (tok.kind !== "eof") {
      this.idx += 1;
    }
    return tok;
  }

  skipNewlines(): void {
    while (this.peek().kind === "newline") {
      this.next();
    }
  }

  isLineEnd(): boolean {
    const k = this.peek().kind;
    return k === "newline" || k === "eof";
  }

  expectLineEnd(): void {
    const tok = this.peek();
    if (tok.kind !== "newline" && tok.kind !== "eof") {
      throw new FlowScriptSyntaxError(`Unexpected token '${tok.value}' at end of statement.`, tok.line, tok.col);
    }
    if (tok.kind === "newline") this.next();
  }

  expectKind(kind: DslTokenKind, desc: string): DslToken {
    const tok = this.peek();
    if (tok.kind !== kind) {
      throw new FlowScriptSyntaxError(`Expected ${desc}, got '${tok.value || tok.kind}'.`, tok.line, tok.col);
    }
    return this.next();
  }

  readValueToken(): string {
    const tok = this.peek();
    if (tok.kind === "string" || tok.kind === "ident" || tok.kind === "number") {
      this.next();
      return tok.value;
    }
    throw new FlowScriptSyntaxError(`Expected value, got '${tok.value || tok.kind}'.`, tok.line, tok.col);
  }

  readStringList(): string[] {
    if (this.peek().kind === "lbracket") {
      this.next();
      const items: string[] = [];
      this.skipNewlines();
      while (this.peek().kind !== "rbracket") {
        if (this.peek().kind === "eof") {
          throw new FlowScriptSyntaxError("Unterminated '[' list.", this.peek().line, this.peek().col);
        }
        items.push(this.readValueToken());
        this.skipNewlines();
        if (this.peek().kind === "comma") {
          this.next();
          this.skipNewlines();
        } else {
          break;
        }
      }
      this.expectKind("rbracket", "']'");
      return items;
    }
    return [this.readValueToken()];
  }

  readBool(defaultValue = true): boolean {
    if (this.peek().kind === "eq") {
      this.next();
      const raw = this.readValueToken();
      if (raw === "true") return true;
      if (raw === "false") return false;
      throw new FlowScriptSyntaxError(
        `Expected boolean 'true' or 'false', got '${raw}'.`,
        this.peek().line,
        this.peek().col
      );
    }
    return defaultValue;
  }

  readEndpoint(): string[] {
    if (this.peek().kind === "lbracket") {
      const list = this.readStringList();
      if (list.length === 0) {
        throw new FlowScriptSyntaxError("Edge endpoint list cannot be empty.", this.peek().line, this.peek().col);
      }
      return list;
    }
    const idTok = this.expectKind("ident", "node id");
    return [idTok.value];
  }
}
