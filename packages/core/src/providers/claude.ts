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

const UNSAFE_PERMISSION_MODES = new Set([
  "bypassPermissions",
  "acceptEdits",
  "auto",
  "dontAsk",
]);

const READONLY_BUILTIN_TOOLS = new Set(["Read", "Glob", "Grep", "Bash"]);

function parseClaudeNdjson(stdout: string): { sessionId?: string; text: string; events: unknown[] } {
  const events: unknown[] = [];
  const textParts: string[] = [];
  let sessionId: string | undefined;
  let resultText: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (typeof evt.session_id === "string") sessionId = evt.session_id;
      if (typeof evt.result === "string") resultText = evt.result;
      const msg = evt.message as Record<string, unknown> | undefined;
      if (msg && Array.isArray(msg.content)) {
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
  };
}

function resolveAccessArgs(
  providerId: string,
  access: NodeAccess,
  extraArgs: string[] = [],
  writeArgs: string[] = []
): { accessArgs: string[]; effectiveExtraArgs: string[] } {
  const tokens = scanCliFlagTokens(extraArgs);
  const hasTools = tokens.some((t) => t.flag === "--tools");
  const hasAllowedTools = tokens.some((t) => t.flag === "--allowedTools");
  const hasStrictMcp = tokens.some((t) => t.flag === "--strict-mcp-config");

  if (access !== "write") {
    for (const tok of tokens) {
      if (tok.flag === "--dangerously-skip-permissions") {
        throw new Error(
          `Provider '${providerId}' (claude) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move write-only flags into 'writeArgs'.`
        );
      }
      if (tok.flag === "--permission-mode" && tok.value && UNSAFE_PERMISSION_MODES.has(tok.value)) {
        throw new Error(
          `Provider '${providerId}' (claude) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move '--permission-mode ${tok.value}' into 'writeArgs'.`
        );
      }
      if (tok.flag === "--tools") {
        const val = tok.value ?? "";
        if (access === "none" && val !== "") {
          throw new Error(
            `Provider '${providerId}' (claude) extraArgs contains '${tok.raw}', conflicting with access='none'.`
          );
        }
        if (access === "readonly" && val !== "") {
          const items = val.split(",").map((s) => s.trim()).filter(Boolean);
          const disallowed = items.filter((t) => !READONLY_BUILTIN_TOOLS.has(t));
          if (disallowed.length > 0) {
            throw new Error(
              `Provider '${providerId}' (claude) extraArgs contains non-readonly tool(s) [${disallowed.join(", ")}] under access='readonly'.`
            );
          }
        }
      }
    }
  }

  const accessArgs: string[] = [];
  if (access === "none") {
    if (!hasTools) accessArgs.push("--tools", "");
    if (!hasStrictMcp) accessArgs.push("--strict-mcp-config");
  } else if (access === "readonly") {
    if (!hasTools) accessArgs.push("--tools", "Read,Glob,Grep,Bash");
    if (!hasAllowedTools) accessArgs.push("--allowedTools", "Read,Glob,Grep,Bash");
    if (!hasStrictMcp) accessArgs.push("--strict-mcp-config");
  }

  const effectiveExtraArgs = access === "write" ? [...extraArgs, ...writeArgs] : [...extraArgs];
  return { accessArgs, effectiveExtraArgs };
}

export class ClaudeCliDriver implements ProviderDriver {
  readonly kind = "claude";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: true,
    supportsStreaming: true,
    supportedAccess: ["none", "readonly", "write"],
  };

  constructor(
    readonly id: string = "claude",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    resolveAccessArgs(this.id, access, this.config?.extraArgs, this.config?.writeArgs);
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const bin = this.config?.bin ?? process.env.CLAUDE_BIN ?? "claude";
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    const { accessArgs, effectiveExtraArgs } = resolveAccessArgs(
      this.id,
      effectiveAccess,
      this.config?.extraArgs,
      this.config?.writeArgs
    );

    const effectivePrompt = applyReadonlyPromptConstraint(req.prompt, effectiveAccess);
    const args: string[] = ["-p", "--output-format", "stream-json", "--verbose"];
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
          providerKind: "claude",
          providerLabel: "Claude",
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
        })
      );
    }

    const parsed = parseClaudeNdjson(res.stdout);
    const text = resolveStructuredCliText({
      providerLabel: "Claude",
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
