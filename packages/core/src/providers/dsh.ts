import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import type { CliProviderConfig, NodeAccess } from "../contracts/index.js";
import {
  applyReadonlyPromptConstraint,
  buildForkDegradePrompt,
  emitAssistantStream,
  extractJsonFromText,
  extractSessionIdFromLine,
  formatCliExitError,
  formatStderrSnippet,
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

export const DSH_NONE_DISABLED_PLUGINS = [
  "tool-bash",
  "tool-pwsh",
  "tool-jobs",
  "tool-fs",
  "tool-fs-search",
  "tool-skill",
  "tool-agent-team",
  "tool-subagent-control",
  "tool-subagent",
  "tool-subagent-fork",
  "tool-workflow",
  "tool-todo",
  "tool-goal",
  "tool-web",
  "plan-mode",
] as const;

export const DSH_DEFAULT_MODEL_PROVIDER = "deepseek-official";

export interface DshModelSpec {
  provider: string;
  model: string;
}

export function parseDshModelSpec(raw: string | undefined): DshModelSpec | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx === -1) {
    return { provider: DSH_DEFAULT_MODEL_PROVIDER, model: trimmed };
  }
  if (slashIdx === 0 || slashIdx === trimmed.length - 1) {
    throw new Error(`Invalid dsh model '${raw}': expected '<model>' or '<provider>/<model>'.`);
  }
  return {
    provider: trimmed.slice(0, slashIdx),
    model: trimmed.slice(slashIdx + 1),
  };
}

export function buildDshPatchYaml(opts: { access: NodeAccess; model?: string }): string | undefined {
  const entries: Array<Record<string, unknown>> = [];
  if (opts.access === "none") {
    for (const id of DSH_NONE_DISABLED_PLUGINS) {
      entries.push({ id, disabled: true });
    }
  }
  const modelSpec = parseDshModelSpec(opts.model);
  if (modelSpec) {
    entries.push({
      id: "agent-default-model",
      config: {
        provider: modelSpec.provider,
        model: modelSpec.model,
      },
    });
  }
  if (entries.length === 0) return undefined;
  return stringifyYaml(entries);
}

interface ParsedDshNdjson {
  sessionId?: string;
  text: string;
  events: unknown[];
  finalError?: string;
  streamError?: string;
}

function extractDshReasonError(reason: unknown): string | undefined {
  if (!reason || typeof reason !== "object" || Array.isArray(reason)) return undefined;
  const rec = reason as Record<string, unknown>;
  if (rec.kind === "aborted") {
    return "turn aborted";
  }
  if (rec.kind !== "error") return undefined;

  const rawErr = rec.error;
  if (typeof rawErr === "string" && rawErr.trim()) {
    return rawErr.trim();
  }
  if (rawErr && typeof rawErr === "object" && !Array.isArray(rawErr)) {
    const errObj = rawErr as Record<string, unknown>;
    const msg = typeof errObj.message === "string" && errObj.message.trim() ? errObj.message.trim() : undefined;
    const code = typeof errObj.code === "string" && errObj.code.trim() ? errObj.code.trim() : undefined;
    if (msg && code && !msg.includes(code)) return `${code}: ${msg}`;
    if (msg) return msg;
    if (code) return code;
  }
  return "turn failed with error";
}

function parseDshNdjson(stdout: string): ParsedDshNdjson {
  const events: unknown[] = [];
  const textParts: string[] = [];
  let sessionId: string | undefined;
  let finalText: string | undefined;
  let finalError: string | undefined;
  let streamError: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (typeof evt.sessionId === "string" && evt.sessionId.trim()) {
        sessionId = evt.sessionId.trim();
      }
      if (evt.type === "text" && typeof evt.text === "string") {
        textParts.push(evt.text);
      } else if (evt.type === "final") {
        if (typeof evt.text === "string") {
          finalText = evt.text;
        }
        const reasonErr = extractDshReasonError(evt.reason);
        if (reasonErr) {
          finalError = reasonErr;
        }
      } else if (evt.type === "error") {
        if (typeof evt.message === "string" && evt.message.trim()) {
          streamError = evt.message.trim();
        } else if (
          evt.error &&
          typeof evt.error === "object" &&
          !Array.isArray(evt.error) &&
          typeof (evt.error as Record<string, unknown>).message === "string"
        ) {
          streamError = ((evt.error as Record<string, unknown>).message as string).trim();
        } else {
          streamError = "unknown error";
        }
      }
    } catch {
      textParts.push(line);
    }
  }

  const text = (finalText !== undefined && finalText.trim().length > 0 ? finalText : textParts.join("\n")).trim();
  return { sessionId, text, events, finalError, streamError };
}

function resolveDshArgs(
  providerId: string,
  access: NodeAccess,
  extraArgs: string[] = [],
  writeArgs: string[] = []
): { launcherArgs: string[]; accessArgs: string[]; appArgs: string[] } {
  const extraTokens = scanCliFlagTokens(extraArgs);
  if (access !== "write") {
    for (const tok of extraTokens) {
      if (tok.flag === "--permission-mode" && tok.value !== "read-only") {
        throw new Error(
          `Provider '${providerId}' (dsh) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move write-only flags into 'writeArgs'.`
        );
      }
      if (tok.flag === "--add-dir") {
        throw new Error(
          `Provider '${providerId}' (dsh) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move write-only flags into 'writeArgs'.`
        );
      }
    }
  }

  const combined = access === "write" ? [...extraArgs, ...writeArgs] : [...extraArgs];
  const launcherArgs: string[] = [];
  const appArgs: string[] = [];

  for (let i = 0; i < combined.length; i += 1) {
    const token = combined[i]!;
    if (
      token === "--profile" ||
      token.startsWith("--profile=") ||
      token === "--from-default-profile" ||
      token.startsWith("--from-default-profile=")
    ) {
      throw new Error(
        `Provider '${providerId}' (dsh) manages '--profile headless' automatically; remove '${token}' from extraArgs/writeArgs.`
      );
    }
    if (token === "--patch") {
      const next = combined[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Provider '${providerId}' (dsh) '--patch' flag is missing a file path.`);
      }
      launcherArgs.push("--patch", next);
      i += 1;
      continue;
    }
    if (token.startsWith("--patch=")) {
      if (!token.slice("--patch=".length).trim()) {
        throw new Error(`Provider '${providerId}' (dsh) '--patch=' flag is missing a file path.`);
      }
      launcherArgs.push(token);
      continue;
    }
    appArgs.push(token);
  }

  const appTokens = scanCliFlagTokens(appArgs);
  const hasPermissionMode = appTokens.some((t) => t.flag === "--permission-mode");
  const hasApprovalPolicy = appTokens.some((t) => t.flag === "--approval-policy");

  const accessArgs: string[] = [];
  if (!hasPermissionMode) {
    accessArgs.push("--permission-mode", access === "write" ? "workspace-write" : "read-only");
  }
  if (!hasApprovalPolicy) {
    accessArgs.push("--approval-policy", "never");
  }

  return { launcherArgs, accessArgs, appArgs };
}

export class DshCliDriver implements ProviderDriver {
  readonly kind = "dsh";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: false,
    supportsStreaming: true,
    supportedAccess: ["none", "readonly", "write"],
  };

  constructor(
    readonly id: string = "dsh",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    resolveDshArgs(this.id, access, this.config?.extraArgs, this.config?.writeArgs);
    parseDshModelSpec(this.config?.model);
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const bin = this.config?.bin ?? process.env.DSH_BIN ?? "dsh";
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    const { launcherArgs, accessArgs, appArgs } = resolveDshArgs(
      this.id,
      effectiveAccess,
      this.config?.extraArgs,
      this.config?.writeArgs
    );

    const effectiveModel = req.model ?? this.config?.model;
    const patchYaml = buildDshPatchYaml({ access: effectiveAccess, model: effectiveModel });

    const degradedFromFork = req.sessionMode === "fork";
    let effectivePrompt = degradedFromFork
      ? buildForkDegradePrompt(req.prompt, req.resumeSummary)
      : req.prompt;
    effectivePrompt = applyReadonlyPromptConstraint(effectivePrompt, effectiveAccess);

    let tempPatchPath: string | undefined;
    try {
      const args: string[] = ["--profile", "headless", ...launcherArgs];
      if (patchYaml) {
        tempPatchPath = join(tmpdir(), `simpleflow-dsh-patch-${randomUUID()}.yml`);
        writeFileSync(tempPatchPath, patchYaml, { encoding: "utf8", mode: 0o600 });
        args.push("--patch", tempPatchPath);
      }

      args.push("--json");
      if (req.sessionMode === "resume" && req.sessionId) {
        args.push("--session-id", req.sessionId);
      }
      args.push(...accessArgs, ...appArgs, "-");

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
            providerKind: "dsh",
            providerLabel: "DSH",
            exitCode: res.exitCode,
            stdout: res.stdout,
            stderr: res.stderr,
          })
        );
      }

      const parsed = parseDshNdjson(res.stdout);
      const stderrSnippet = formatStderrSnippet(res.stderr);
      const stderrSuffix = stderrSnippet ? ` (stderr: ${stderrSnippet})` : "";
      if (parsed.finalError) {
        throw new Error(`DSH CLI failed: ${parsed.finalError}${stderrSuffix}`);
      }
      if (parsed.streamError) {
        throw new Error(`DSH CLI error: ${parsed.streamError}${stderrSuffix}`);
      }

      const text = resolveStructuredCliText({
        providerLabel: "DSH",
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
    } finally {
      if (tempPatchPath) {
        rmSync(tempPatchPath, { force: true });
      }
    }
  }
}
