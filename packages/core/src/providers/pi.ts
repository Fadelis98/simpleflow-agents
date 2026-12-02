import type { CliProviderConfig, NodeAccess } from "../contracts/index.js";
import { emitAssistantStream, extractJsonFromText, spawnStreamingCli } from "./base.js";
import type {
  DriverCapabilities,
  DriverInvokeRequest,
  DriverInvokeResult,
  ProviderDriver,
} from "./types.js";

function parsePiJsonl(stdout: string): { sessionId?: string; text: string; events: unknown[] } {
  const events: unknown[] = [];
  const textParts: string[] = [];
  let sessionId: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (typeof evt.sessionId === "string") sessionId = evt.sessionId;
      if (typeof evt.session_id === "string") sessionId = evt.session_id;
      if (typeof evt.text === "string") {
        textParts.push(evt.text);
      } else if (typeof evt.delta === "string") {
        textParts.push(evt.delta);
      } else if (evt.message && typeof evt.message === "object") {
        const content = (evt.message as Record<string, unknown>).content;
        if (typeof content === "string") textParts.push(content);
      }
    } catch {
      textParts.push(line);
    }
  }

  return { sessionId, text: textParts.join("\n").trim(), events };
}

export class PiCliDriver implements ProviderDriver {
  readonly kind = "pi";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: true,
    supportsStreaming: true,
    supportedAccess: ["readonly", "write"],
  };

  constructor(
    readonly id: string = "pi",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    if (access === "none") {
      throw new Error(
        `Provider '${this.id}' (pi) does not support access='none'. Set access=readonly or use a zero-tool provider.`
      );
    }
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    this.validateAccess(effectiveAccess);
    const bin = this.config?.bin ?? process.env.PI_BIN ?? "pi";
    const args: string[] = ["--mode", "json"];
    const model = req.model ?? this.config?.model;
    if (model) args.push("--model", model);

    if (req.sessionMode === "resume" && req.sessionId) {
      args.push("--session", req.sessionId);
    } else if (req.sessionMode === "fork" && req.sessionId) {
      args.push("--fork", req.sessionId);
    }

    args.push("-p", req.prompt);

    if (this.config?.extraArgs?.length) {
      args.push(...this.config.extraArgs);
    }
    if (effectiveAccess === "write" && this.config?.writeArgs?.length) {
      args.push(...this.config.writeArgs);
    }

    const res = await spawnStreamingCli({
      bin,
      args,
      cwd: req.cwd,
      timeoutMs: req.timeoutMs ?? this.config?.timeoutMs ?? 0,
      idleTimeoutMs: req.idleTimeoutMs ?? this.config?.idleTimeoutMs ?? 1_800_000,
      signal: req.signal,
      onLine: (stream, line) => req.onStream?.({ stream, chunk: line + "\n" }),
    });

    if (res.exitCode !== 0) {
      throw new Error(`Pi CLI exited with code ${res.exitCode}: ${res.stderr.trim() || res.stdout.trim()}`);
    }

    const parsed = parsePiJsonl(res.stdout);
    const text = parsed.text || res.stdout.trim();
    emitAssistantStream(req.onStream, text);

    return {
      providerId: req.providerId,
      text,
      data: req.outputSchema ? extractJsonFromText(text) : undefined,
      sessionId: parsed.sessionId,
      noop: req.stepType === "probe" ? text.trimStart().startsWith("NO_OP") : undefined,
      durationMs: res.durationMs,
      rawEvents: parsed.events,
    };
  }
}
