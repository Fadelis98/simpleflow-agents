import type { CliProviderConfig, NodeAccess } from "../contracts/index.js";
import {
  applyReadonlyPromptConstraint,
  emitAssistantStream,
  extractJsonFromText,
  extractSessionIdFromLine,
  formatCliExitError,
  resolveStructuredCliText,
  scanCliFlagTokens,
  spawnStreamingCli,
} from "./base.js";
import type {
  DriverCapabilities,
  DriverInvokeRequest,
  DriverInvokeResult,
  ProviderDriver,
} from "./types.js";

const PI_READONLY_TOOLS = new Set(["read", "bash", "grep", "find", "ls"]);

function extractAssistantContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as Record<string, unknown>).type === "text") {
      const t = (block as Record<string, unknown>).text;
      if (typeof t === "string") parts.push(t);
    }
  }
  return parts.join("");
}

function parsePiJsonl(stdout: string): { sessionId?: string; text: string; events: unknown[] } {
  const events: unknown[] = [];
  const finalTexts: string[] = [];
  const deltaTexts: string[] = [];
  let sessionId: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (evt.type === "session" && typeof evt.id === "string") {
        sessionId = evt.id;
      } else if (typeof evt.sessionId === "string") {
        sessionId = evt.sessionId;
      } else if (typeof evt.session_id === "string") {
        sessionId = evt.session_id;
      }

      if (evt.type === "message_update" && evt.assistantMessageEvent && typeof evt.assistantMessageEvent === "object") {
        const ame = evt.assistantMessageEvent as Record<string, unknown>;
        if (ame.type === "text_delta" && typeof ame.delta === "string") {
          deltaTexts.push(ame.delta);
        }
      } else if (
        (evt.type === "message_end" || evt.type === "turn_end") &&
        evt.message &&
        typeof evt.message === "object"
      ) {
        const msg = evt.message as Record<string, unknown>;
        if (msg.role === "assistant") {
          const text = extractAssistantContentText(msg.content);
          if (text && (evt.type === "message_end" || finalTexts[finalTexts.length - 1] !== text)) {
            finalTexts.push(text);
          }
        }
      } else if (typeof evt.text === "string") {
        finalTexts.push(evt.text);
      }
    } catch {
      finalTexts.push(line);
    }
  }

  const text = (finalTexts.length > 0 ? finalTexts.join("\n") : deltaTexts.join("")).trim();
  return { sessionId, text, events };
}

function resolvePiAccessArgs(
  providerId: string,
  access: NodeAccess,
  extraArgs: string[] = [],
  writeArgs: string[] = []
): { accessArgs: string[]; effectiveExtraArgs: string[] } {
  const tokens = scanCliFlagTokens(extraArgs);
  const hasTools = tokens.some((t) => t.flag === "--tools" || t.flag === "-t");
  const hasNoTools = tokens.some((t) => t.flag === "--no-tools" || t.flag === "-nt");

  if (access !== "write") {
    for (const tok of tokens) {
      if (tok.flag === "--tools" || tok.flag === "-t") {
        const val = tok.value ?? "";
        if (access === "none") {
          throw new Error(
            `Provider '${providerId}' (pi) extraArgs contains '${tok.raw}', conflicting with access='none'.`
          );
        }
        const items = val
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const disallowed = items.filter((t) => !PI_READONLY_TOOLS.has(t));
        if (disallowed.length > 0) {
          throw new Error(
            `Provider '${providerId}' (pi) extraArgs contains non-readonly tool(s) [${disallowed.join(", ")}] under access='readonly'.`
          );
        }
      }
    }
  }

  const accessArgs: string[] = [];
  if (access === "none") {
    if (!hasNoTools) accessArgs.push("--no-tools");
  } else if (access === "readonly") {
    if (!hasTools && !hasNoTools) accessArgs.push("--tools", "read,bash,grep,find,ls");
  }

  const effectiveExtraArgs = access === "write" ? [...extraArgs, ...writeArgs] : [...extraArgs];
  return { accessArgs, effectiveExtraArgs };
}

export class PiCliDriver implements ProviderDriver {
  readonly kind = "pi";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: true,
    supportsStreaming: true,
    supportedAccess: ["none", "readonly", "write"],
  };

  constructor(
    readonly id: string = "pi",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    resolvePiAccessArgs(this.id, access, this.config?.extraArgs, this.config?.writeArgs);
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    const { accessArgs, effectiveExtraArgs } = resolvePiAccessArgs(
      this.id,
      effectiveAccess,
      this.config?.extraArgs,
      this.config?.writeArgs
    );
    const bin = this.config?.bin ?? process.env.PI_BIN ?? "pi";
    const args: string[] = ["--mode", "json"];
    const model = req.model ?? this.config?.model;
    if (model) args.push("--model", model);

    if (accessArgs.length > 0) {
      args.push(...accessArgs);
    }

    if (req.sessionMode === "resume" && req.sessionId) {
      args.push("--session", req.sessionId);
    } else if (req.sessionMode === "fork" && req.sessionId) {
      args.push("--fork", req.sessionId);
    }

    if (effectiveExtraArgs.length > 0) {
      args.push(...effectiveExtraArgs);
    }

    const effectivePrompt = applyReadonlyPromptConstraint(req.prompt, effectiveAccess);
    args.push("-p");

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
          providerKind: "pi",
          providerLabel: "Pi",
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
        })
      );
    }

    const parsed = parsePiJsonl(res.stdout);
    const text = resolveStructuredCliText({
      providerLabel: "Pi",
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
