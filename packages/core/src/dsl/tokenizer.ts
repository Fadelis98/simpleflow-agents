export type DslTokenKind =
  | "ident"
  | "string"
  | "number"
  | "arrow"
  | "context_arrow"
  | "lbracket"
  | "rbracket"
  | "lbrace"
  | "rbrace"
  | "eq"
  | "comma"
  | "newline"
  | "eof";

export interface DslToken {
  kind: DslTokenKind;
  value: string;
  line: number;
  col: number;
}

export class FlowScriptSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly col: number
  ) {
    super(`Line ${line}:${col}: ${message}`);
    this.name = "FlowScriptSyntaxError";
  }
}

export function tokenizeFlowScript(source: string): DslToken[] {
  const tokens: DslToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (count = 1) => {
    for (let k = 0; k < count; k += 1) {
      if (source[i] === "\n") {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };

  while (i < source.length) {
    const ch = source[i]!;

    if (ch === " " || ch === "\t" || ch === "\r") {
      advance();
      continue;
    }

    if (ch === "\n") {
      tokens.push({ kind: "newline", value: "\n", line, col });
      advance();
      continue;
    }

    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") {
        advance();
      }
      continue;
    }

    if (ch === "-" && source[i + 1] === ">") {
      tokens.push({ kind: "arrow", value: "->", line, col });
      advance(2);
      continue;
    }

    if (ch === "~" && source[i + 1] === ">") {
      tokens.push({ kind: "context_arrow", value: "~>", line, col });
      advance(2);
      continue;
    }

    if (ch === "[") {
      tokens.push({ kind: "lbracket", value: "[", line, col });
      advance();
      continue;
    }

    if (ch === "]") {
      tokens.push({ kind: "rbracket", value: "]", line, col });
      advance();
      continue;
    }

    if (ch === "{") {
      tokens.push({ kind: "lbrace", value: "{", line, col });
      advance();
      continue;
    }

    if (ch === "}") {
      tokens.push({ kind: "rbrace", value: "}", line, col });
      advance();
      continue;
    }

    if (ch === "=") {
      tokens.push({ kind: "eq", value: "=", line, col });
      advance();
      continue;
    }

    if (ch === ",") {
      tokens.push({ kind: "comma", value: ",", line, col });
      advance();
      continue;
    }

    if (source.slice(i, i + 3) === '"""') {
      const startLine = line;
      const startCol = col;
      advance(3);
      if (source[i] === "\r" && source[i + 1] === "\n") {
        advance(2);
      } else if (source[i] === "\n") {
        advance(1);
      }
      let buf = "";
      let closed = false;
      while (i < source.length) {
        if (source[i] === "\\" && source.slice(i + 1, i + 4) === '"""') {
          buf += '"""';
          advance(4);
          continue;
        }
        if (source.slice(i, i + 3) === '"""') {
          closed = true;
          advance(3);
          break;
        }
        buf += source[i]!;
        advance();
      }
      if (!closed) {
        throw new FlowScriptSyntaxError('Unterminated triple-quoted string """.', startLine, startCol);
      }
      if (buf.endsWith("\r\n")) {
        buf = buf.slice(0, -2);
      } else if (buf.endsWith("\n")) {
        buf = buf.slice(0, -1);
      }
      tokens.push({ kind: "string", value: buf, line: startLine, col: startCol });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      const startCol = col;
      advance();
      let buf = "";
      let closed = false;
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\") {
          const next = source[i + 1];
          if (next === undefined) break;
          if (next === "n") buf += "\n";
          else if (next === "t") buf += "\t";
          else if (next === "r") buf += "\r";
          else buf += next;
          advance(2);
          continue;
        }
        if (c === quote) {
          closed = true;
          advance();
          break;
        }
        if (c === "\n") {
          break;
        }
        buf += c;
        advance();
      }
      if (!closed) {
        throw new FlowScriptSyntaxError(`Unterminated string literal (${quote}).`, startLine, startCol);
      }
      tokens.push({ kind: "string", value: buf, line: startLine, col: startCol });
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(source[i + 1] ?? ""))) {
      const startLine = line;
      const startCol = col;
      let raw = "";
      if (ch === "-") {
        raw += "-";
        advance();
      }
      while (i < source.length && /[0-9.]/.test(source[i]!)) {
        raw += source[i]!;
        advance();
      }
      if (!/^-?\d+(?:\.\d+)?$/.test(raw)) {
        throw new FlowScriptSyntaxError(`Invalid number literal '${raw}'.`, startLine, startCol);
      }
      tokens.push({ kind: "number", value: raw, line: startLine, col: startCol });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      let word = "";
      while (i < source.length) {
        const cur = source[i]!;
        if ((cur === "-" || cur === "~") && source[i + 1] === ">") {
          break;
        }
        if (/[A-Za-z0-9_.:/-]/.test(cur)) {
          word += cur;
          advance();
        } else {
          break;
        }
      }
      tokens.push({ kind: "ident", value: word, line: startLine, col: startCol });
      continue;
    }

    throw new FlowScriptSyntaxError(`Unexpected character '${ch}'.`, line, col);
  }

  tokens.push({ kind: "eof", value: "", line, col });
  return tokens;
}
