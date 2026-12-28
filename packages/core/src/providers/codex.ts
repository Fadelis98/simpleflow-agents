import type { CliProviderConfig, NodeAccess } from "../contracts/index.js";
import {
  buildForkDegradePrompt,
  emitAssistantStream,
  extractJsonFromText,
  extractSessionIdFromLine,
  formatCliExitError,
  resolveStructuredCliText,
  scanCliFlagTokens,
  spawnStreamingCli,
  type CliFlagToken,
} from "./base.js";
import type {
  DriverCapabilities,
  DriverInvokeRequest,
  DriverInvokeResult,
  ProviderDriver,
} from "./types.js";

function parseCodexJsonl(stdout: string): { sessionId?: string; text: string; events: unknown[] } {
  const events: unknown[] = [];
  const textParts: string[] = [];
  let sessionId: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (typeof evt.thread_id === "string") sessionId = evt.thread_id;
      if (typeof evt.session_id === "string") sessionId = evt.session_id;
      const item = evt.item as Record<string, unknown> | undefined;
      if (item && typeof item.text === "string" && (item.type === "agent_message" || item.role === "assistant")) {
        textParts.push(item.text);
      } else if (typeof evt.text === "string") {
        textParts.push(evt.text);
      } else if (typeof evt.message === "string") {
        textParts.push(evt.message);
      }
    } catch {
      textParts.push(line);
    }
  }

  return { sessionId, text: textParts.join("\n").trim(), events };
}

function hasExplicitCodexApprovalPolicy(tokens: CliFlagToken[]): boolean {
  return tokens.some(
    (t) =>
      t.flag === "--ask-for-approval" ||
      t.flag === "-a" ||
      t.flag === "--full-auto" ||
      t.flag === "--dangerously-bypass-approvals-and-sandbox" ||
      t.flag === "--yolo" ||
      ((t.flag === "-c" || t.flag === "--config") &&
        typeof t.value === "string" &&
        /^\s*approval_policy\s*=/.test(t.value))
  );
}

function resolveCodexAccessArgs(
  providerId: string,
  access: NodeAccess,
  extraArgs: string[] = [],
  writeArgs: string[] = []
): { accessArgs: string[]; effectiveExtraArgs: string[] } {
  if (access === "none") {
    throw new Error(
      `Provider '${providerId}' (codex) does not support access='none' (Codex CLI has no zero-tool mode). Set access=readonly on the node or use a zero-tool provider (e.g. claude, dsh, pi, or antigravity).`
    );
  }

  const tokens = scanCliFlagTokens(extraArgs);
  const sandboxTokens = tokens.filter((t) => t.flag === "-s" || t.flag === "--sandbox");
  const hasWriteBypass = tokens.some(
    (t) =>
      t.flag === "--full-auto" ||
      t.flag === "--dangerously-bypass-approvals-and-sandbox" ||
      t.flag === "--yolo"
  );

  if (access === "readonly") {
    if (hasWriteBypass) {
      throw new Error(
        `Provider '${providerId}' (codex) extraArgs contains write/bypass flag(s) conflicting with access='readonly'. Move write-only flags into 'writeArgs'.`
      );
    }
    const conflictingSandbox = sandboxTokens.find((t) => t.value !== "read-only");
    if (conflictingSandbox) {
      throw new Error(
        `Provider '${providerId}' (codex) extraArgs contains '${conflictingSandbox.raw}', conflicting with access='readonly'.`
      );
    }
    const accessArgs: string[] = [];
    if (sandboxTokens.length === 0) {
      accessArgs.push("-s", "read-only");
    }
    if (!hasExplicitCodexApprovalPolicy(tokens)) {
      accessArgs.push("-c", 'approval_policy="never"');
    }
    return {
      accessArgs,
      effectiveExtraArgs: [...extraArgs],
    };
  }

  const effectiveExtraArgs = [...extraArgs, ...writeArgs];
  const mergedTokens = scanCliFlagTokens(effectiveExtraArgs);
  const hasExplicitSandbox = mergedTokens.some(
    (t) =>
      t.flag === "-s" ||
      t.flag === "--sandbox" ||
      t.flag === "--full-auto" ||
      t.flag === "--dangerously-bypass-approvals-and-sandbox" ||
      t.flag === "--yolo"
  );

  const accessArgs: string[] = [];
  if (!hasExplicitSandbox) {
    accessArgs.push("-s", "workspace-write");
  }
  if (!hasExplicitCodexApprovalPolicy(mergedTokens)) {
    accessArgs.push("-c", 'approval_policy="never"');
  }

  return {
    accessArgs,
    effectiveExtraArgs,
  };
}

export class CodexCliDriver implements ProviderDriver {
  readonly kind = "codex";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: false,
    supportsStreaming: true,
    supportedAccess: ["readonly", "write"],
  };

  constructor(
    readonly id: string = "codex",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    resolveCodexAccessArgs(this.id, access, this.config?.extraArgs, this.config?.writeArgs);
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const bin = this.config?.bin ?? process.env.CODEX_BIN ?? "codex";
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    const { accessArgs, effectiveExtraArgs } = resolveCodexAccessArgs(
      this.id,
      effectiveAccess,
      this.config?.extraArgs,
      this.config?.writeArgs
    );

    const degradedFromFork = req.sessionMode === "fork";
    const effectivePrompt = degradedFromFork
      ? buildForkDegradePrompt(req.prompt, req.resumeSummary)
      : req.prompt;

    const args: string[] = ["exec", "--json"];
    const model = req.model ?? this.config?.model;
    if (model) args.push("--model", model);

    // Place sandbox/extraArgs before the subcommand/prompt so top-level `codex exec` flags
    // such as `-s read-only` remain valid when invoking `codex exec ... resume <id> <prompt>`.
    if (accessArgs.length > 0) {
      args.push(...accessArgs);
    }
    if (effectiveExtraArgs.length > 0) {
      args.push(...effectiveExtraArgs);
    }

    if (req.sessionMode === "resume" && req.sessionId) {
      args.push("resume", req.sessionId, "-");
    } else {
      args.push("-");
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
          providerKind: "codex",
          providerLabel: "Codex",
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
        })
      );
    }

    const parsed = parseCodexJsonl(res.stdout);
    const text = resolveStructuredCliText({
      providerLabel: "Codex",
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
      degradedFromFork: degradedFromFork || undefined,
      durationMs: res.durationMs,
      rawEvents: parsed.events,
    };
  }
}
