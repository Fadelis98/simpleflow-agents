import type { CliProviderConfig, NodeAccess } from "../contracts/index.js";
import {
  applyReadonlyPromptConstraint,
  emitAssistantStream,
  extractJsonFromText,
  extractSessionIdFromLine,
  formatCliExitError,
  formatStderrSnippet,
  resolveStructuredCliText,
  spawnStreamingCli,
} from "./base.js";
import type {
  DriverCapabilities,
  DriverInvokeRequest,
  DriverInvokeResult,
  ProviderDriver,
} from "./types.js";

export const QWEN_READONLY_BUILTIN_TOOLS = new Set(["Read", "Glob", "Grep", "Bash"]);

const SAFE_NON_WRITE_PERMISSION_MODES = new Set(["default"]);

interface FlagOccurrence {
  flag: string;
  raw: string;
  values: string[];
}

function collectFlagOccurrences(
  args: string[],
  flagNames: ReadonlySet<string>,
  opts?: { variadic?: boolean }
): FlagOccurrence[] {
  const variadic = opts?.variadic ?? false;
  const out: FlagOccurrence[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "--") break;
    if (!token.startsWith("-")) continue;

    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      const flag = token.slice(0, eqIdx);
      if (flagNames.has(flag)) {
        out.push({ flag, raw: token, values: [token.slice(eqIdx + 1)] });
      }
      continue;
    }

    if (!flagNames.has(token)) continue;

    const values: string[] = [];
    if (variadic) {
      while (i + 1 < args.length) {
        const next = args[i + 1]!;
        if (next.startsWith("-")) break;
        values.push(next);
        i += 1;
      }
    } else if (i + 1 < args.length && !args[i + 1]!.startsWith("-")) {
      values.push(args[i + 1]!);
      i += 1;
    }

    out.push({
      flag: token,
      raw: values.length > 0 ? `${token} ${values.join(" ")}` : token,
      values,
    });
  }
  return out;
}

function parseToolNames(values: string[]): string[] {
  const names: string[] = [];
  for (const val of values) {
    for (const part of val.split(",")) {
      const trimmed = part.trim();
      if (trimmed) names.push(trimmed);
    }
  }
  return names;
}

function extractQwenErrorText(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const text = extractQwenErrorText(item);
      if (text && !parts.includes(text)) parts.push(text);
    }
    return parts.length > 0 ? parts.join("; ") : undefined;
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    return (
      extractQwenErrorText(rec.message) ??
      extractQwenErrorText(rec.error) ??
      extractQwenErrorText(rec.detail) ??
      extractQwenErrorText(rec.code)
    );
  }
  return undefined;
}

interface ParsedQwenNdjson {
  sessionId?: string;
  text: string;
  events: unknown[];
  resultError?: string;
  streamError?: string;
}

export function parseQwenNdjson(stdout: string): ParsedQwenNdjson {
  const events: unknown[] = [];
  const textParts: string[] = [];
  let sessionId: string | undefined;
  let resultText: string | undefined;
  let resultError: string | undefined;
  let streamError: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (typeof evt.session_id === "string" && evt.session_id.trim()) {
        sessionId = evt.session_id.trim();
      }
      if (evt.type === "result") {
        if (evt.is_error === true) {
          const parts: string[] = [];
          const resText = extractQwenErrorText(evt.result);
          const errList = extractQwenErrorText(evt.errors);
          const errObj = extractQwenErrorText(evt.error);
          if (resText) parts.push(resText);
          if (errList && !parts.some((p) => p.includes(errList))) parts.push(errList);
          if (errObj && !parts.some((p) => p.includes(errObj))) parts.push(errObj);
          resultError = parts.length > 0 ? parts.join("; ") : "turn failed with error";
        } else if (typeof evt.result === "string") {
          resultText = evt.result;
        }
        continue;
      }
      if (evt.type === "error") {
        streamError =
          extractQwenErrorText(evt.message) ??
          extractQwenErrorText(evt.error) ??
          "unknown error";
        continue;
      }
      const msg = evt.message as Record<string, unknown> | undefined;
      if (evt.type === "assistant" && msg && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && typeof block === "object" && (block as Record<string, unknown>).type === "text") {
            const t = (block as Record<string, unknown>).text;
            if (typeof t === "string") textParts.push(t);
          }
        }
      } else if (typeof evt.text === "string") {
        textParts.push(evt.text);
      }
    } catch {
      textParts.push(line);
    }
  }

  return {
    sessionId,
    text: (resultText?.trim() ? resultText : textParts.join("\n")).trim(),
    events,
    resultError,
    streamError,
  };
}

function resolveQwenAccessArgs(
  providerId: string,
  access: NodeAccess,
  extraArgs: string[] = [],
  writeArgs: string[] = []
): { accessArgs: string[]; effectiveExtraArgs: string[] } {
  const effectiveExtraArgs = access === "write" ? [...extraArgs, ...writeArgs] : [...extraArgs];

  for (const tok of collectFlagOccurrences(effectiveExtraArgs, new Set(["-o", "--output-format"]))) {
    throw new Error(
      `Provider '${providerId}' (qwen) manages '--output-format stream-json' automatically; remove '${tok.raw}' from extraArgs/writeArgs.`
    );
  }
  for (const tok of collectFlagOccurrences(effectiveExtraArgs, new Set(["-i", "--prompt-interactive"]))) {
    throw new Error(
      `Provider '${providerId}' (qwen) runs non-interactively with '-p'; remove '${tok.raw}' from extraArgs/writeArgs.`
    );
  }

  if (access !== "write") {
    for (const tok of collectFlagOccurrences(extraArgs, new Set(["--dangerously-skip-permissions"]))) {
      throw new Error(
        `Provider '${providerId}' (qwen) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move write-only flags into 'writeArgs'.`
      );
    }
    for (const tok of collectFlagOccurrences(extraArgs, new Set(["--permission-mode"]))) {
      const mode = tok.values[0];
      if (!mode || !SAFE_NON_WRITE_PERMISSION_MODES.has(mode)) {
        throw new Error(
          `Provider '${providerId}' (qwen) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move '${tok.raw}' into 'writeArgs'.`
        );
      }
    }
    for (const tok of collectFlagOccurrences(extraArgs, new Set(["--add-dir"]))) {
      throw new Error(
        `Provider '${providerId}' (qwen) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move write-only flags into 'writeArgs'.`
      );
    }
    for (const tok of collectFlagOccurrences(extraArgs, new Set(["--tools"]), { variadic: true })) {
      const items = parseToolNames(tok.values);
      if (access === "none" && items.length > 0) {
        throw new Error(
          `Provider '${providerId}' (qwen) extraArgs contains '${tok.raw}', conflicting with access='none'.`
        );
      }
      if (access === "readonly" && items.length > 0) {
        const disallowed = items.filter((t) => !QWEN_READONLY_BUILTIN_TOOLS.has(t));
        if (disallowed.length > 0) {
          throw new Error(
            `Provider '${providerId}' (qwen) extraArgs contains non-readonly tool(s) [${disallowed.join(", ")}] under access='readonly'.`
          );
        }
      }
    }
    for (const tok of collectFlagOccurrences(extraArgs, new Set(["--allowed-tools", "--allowedTools"]), { variadic: true })) {
      const items = parseToolNames(tok.values);
      if (access === "none") {
        throw new Error(
          `Provider '${providerId}' (qwen) extraArgs contains '${tok.raw}', conflicting with access='none'.`
        );
      }
      if (access === "readonly") {
        const disallowed = items.filter((t) => !QWEN_READONLY_BUILTIN_TOOLS.has(t));
        if (disallowed.length > 0) {
          throw new Error(
            `Provider '${providerId}' (qwen) extraArgs contains non-readonly allowed tool(s) [${disallowed.join(", ")}] under access='readonly'.`
          );
        }
      }
    }
  }

  const hasTools = collectFlagOccurrences(effectiveExtraArgs, new Set(["--tools"]), { variadic: true }).length > 0;
  const hasAllowedTools =
    collectFlagOccurrences(effectiveExtraArgs, new Set(["--allowed-tools", "--allowedTools"]), { variadic: true }).length > 0;
  const hasStrictMcp = collectFlagOccurrences(effectiveExtraArgs, new Set(["--strict-mcp-config"])).length > 0;
  const hasPermissionMode = collectFlagOccurrences(effectiveExtraArgs, new Set(["--permission-mode"])).length > 0;
  const hasDangerouslySkip =
    collectFlagOccurrences(effectiveExtraArgs, new Set(["--dangerously-skip-permissions"])).length > 0;

  const accessArgs: string[] = [];
  if (access === "none") {
    if (!hasTools) accessArgs.push("--tools", "");
    if (!hasStrictMcp) accessArgs.push("--strict-mcp-config");
  } else if (access === "readonly") {
    if (!hasTools) accessArgs.push("--tools", "Read,Glob,Grep,Bash");
    if (!hasAllowedTools) accessArgs.push("--allowed-tools", "Read,Glob,Grep,Bash");
    if (!hasStrictMcp) accessArgs.push("--strict-mcp-config");
  } else if (!hasPermissionMode && !hasDangerouslySkip) {
    accessArgs.push("--permission-mode", "bypass_permissions");
  }

  return { accessArgs, effectiveExtraArgs };
}

export class QwenCliDriver implements ProviderDriver {
  readonly kind = "qwen";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: true,
    supportsStreaming: true,
    supportedAccess: ["none", "readonly", "write"],
  };

  constructor(
    readonly id: string = "qwen",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    resolveQwenAccessArgs(this.id, access, this.config?.extraArgs, this.config?.writeArgs);
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const bin = this.config?.bin ?? process.env.QWEN_BIN ?? "qwen";
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    const { accessArgs, effectiveExtraArgs } = resolveQwenAccessArgs(
      this.id,
      effectiveAccess,
      this.config?.extraArgs,
      this.config?.writeArgs
    );

    const effectivePrompt = applyReadonlyPromptConstraint(req.prompt, effectiveAccess);
    const args: string[] = ["-p", "--output-format", "stream-json"];
    const model = req.model ?? this.config?.model;
    if (model) args.push("--model", model);

    if (req.sessionMode === "resume" && req.sessionId) {
      args.push("--resume", req.sessionId);
    } else if (req.sessionMode === "fork" && req.sessionId) {
      args.push("--resume", req.sessionId, "--fork-session");
    }

    if (accessArgs.length > 0) {
      args.push(...accessArgs);
    }
    if (effectiveExtraArgs.length > 0) {
      args.push(...effectiveExtraArgs);
    }

    const res = await spawnStreamingCli({
      bin,
      args,
      cwd: req.cwd,
      stdin: effectivePrompt,
      timeoutMs: req.timeoutMs ?? this.config?.timeoutMs ?? 0,
      idleTimeoutMs: req.idleTimeoutMs ?? this.config?.idleTimeoutMs ?? 1_800_000,
      signal: req.signal,
      onLine: (stream, line) => {
        if (stream === "stdout") {
          const sid = extractSessionIdFromLine(line);
          if (sid) req.onSessionId?.(sid);
        }
        req.onStream?.({ stream, chunk: line + "\n" });
      },
    });

    if (res.exitCode !== 0) {
      throw new Error(
        formatCliExitError({
          providerKind: "qwen",
          providerLabel: "Qwen",
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
        })
      );
    }

    const parsed = parseQwenNdjson(res.stdout);
    const stderrSnippet = formatStderrSnippet(res.stderr);
    const stderrSuffix = stderrSnippet ? ` (stderr: ${stderrSnippet})` : "";
    if (parsed.resultError) {
      throw new Error(`Qwen CLI failed: ${parsed.resultError}${stderrSuffix}`);
    }
    if (parsed.streamError) {
      throw new Error(`Qwen CLI error: ${parsed.streamError}${stderrSuffix}`);
    }

    const text = resolveStructuredCliText({
      providerLabel: "Qwen",
      parsedText: parsed.text,
      eventsCount: parsed.events.length,
      stdout: res.stdout,
      stderr: res.stderr,
    });
    emitAssistantStream(req.onStream, text);

    return {
      providerId: req.providerId,
      text,
      data: req.outputSchema ? extractJsonFromText(text) : undefined,
      sessionId: parsed.sessionId,
      durationMs: res.durationMs,
      rawEvents: parsed.events,
    };
  }
}
