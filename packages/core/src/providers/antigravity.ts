import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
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

const UNSAFE_AGY_MODES = new Set(["auto", "accept-edits", "edit", "write", "bypass"]);
const AGY_NONE_SETTINGS = JSON.stringify({
  permissions: { deny: ["read_file", "write_file", "edit_file", "command"] },
});

function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

export function resolveLinkedWorktreeGitReadPaths(cwd: string): string[] {
  if (!cwd || !existsSync(cwd)) return [];
  let stdout: string;
  try {
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.GIT_DIR;
    delete cleanEnv.GIT_WORK_TREE;
    delete cleanEnv.GIT_INDEX_FILE;
    delete cleanEnv.GIT_COMMON_DIR;
    delete cleanEnv.GIT_OBJECT_DIRECTORY;
    delete cleanEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    stdout = execFileSync("git", ["rev-parse", "--git-common-dir", "--show-toplevel"], {
      cwd,
      env: cleanEnv,
      encoding: "utf8",
      timeout: 3_000,
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return [];
  }

  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const commonDir = resolve(cwd, lines[0]!);
  const toplevel = resolve(cwd, lines[1]!);
  const dotGitPath = join(toplevel, ".git");

  const canonCommonDir = safeRealpath(commonDir);
  const canonToplevel = safeRealpath(toplevel);
  const rel = relative(canonToplevel, canonCommonDir);
  const isCommonInsideToplevel = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));

  let dotGitIsFile = false;
  try {
    dotGitIsFile = lstatSync(dotGitPath).isFile();
  } catch {
    dotGitIsFile = false;
  }

  if (isCommonInsideToplevel && !dotGitIsFile) {
    return [];
  }

  return [...new Set([commonDir, dotGitPath])];
}

function buildAgyReadonlySettings(cwd?: string): string {
  const extraReadPaths = cwd ? resolveLinkedWorktreeGitReadPaths(cwd) : [];
  const allow = ["read_file", "command", ...extraReadPaths.map((p) => `read_file(${p})`)];
  return JSON.stringify({
    permissions: { allow, deny: ["write_file", "edit_file"] },
  });
}

function parseAgyStreamJson(stdout: string): {
  sessionId?: string;
  text: string;
  events: unknown[];
  errorStatus?: string;
  deniedActions: string[];
} {
  const events: unknown[] = [];
  const deniedActions: string[] = [];
  const seenDenied = new Set<string>();
  let sessionId: string | undefined;
  let responseText: string | undefined;
  let errorStatus: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      events.push(evt);
      if (typeof evt.conversation_id === "string" && evt.conversation_id.trim()) {
        sessionId = evt.conversation_id.trim();
      }
      if (evt.result && typeof evt.result === "object") {
        const res = evt.result as Record<string, unknown>;
        if (typeof res.conversation_id === "string" && res.conversation_id.trim()) {
          sessionId = res.conversation_id.trim();
        }
        if (typeof res.status === "string" && res.status !== "SUCCESS") {
          errorStatus = res.status;
        }
        if (typeof res.response === "string") {
          responseText = res.response;
        }
        if (Array.isArray(res.denied_actions)) {
          for (const entry of res.denied_actions) {
            let name = "";
            if (typeof entry === "string") {
              name = entry.trim();
            } else if (entry && typeof entry === "object") {
              const rec = entry as Record<string, unknown>;
              if (typeof rec.action === "string" && rec.action.trim()) {
                name = rec.action.trim();
              } else if (typeof rec.display_name === "string" && rec.display_name.trim()) {
                name = rec.display_name.trim();
              }
            }
            if (name && !seenDenied.has(name)) {
              seenDenied.add(name);
              deniedActions.push(name);
            }
          }
        }
      }
    } catch {
      // Ignore non-JSON diagnostic lines
    }
  }

  return {
    sessionId,
    text: (responseText ?? "").trim(),
    events,
    errorStatus,
    deniedActions,
  };
}

function resolveAgyAccessArgs(
  providerId: string,
  access: NodeAccess,
  extraArgs: string[] = [],
  writeArgs: string[] = [],
  cwd?: string
): { accessArgs: string[]; effectiveExtraArgs: string[] } {
  const tokens = scanCliFlagTokens(extraArgs);

  if (access !== "write") {
    for (const tok of tokens) {
      if (tok.flag === "--dangerously-skip-permissions") {
        throw new Error(
          `Provider '${providerId}' (antigravity) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move write-only flags into 'writeArgs'.`
        );
      }
      if (tok.flag === "--mode" && tok.value && UNSAFE_AGY_MODES.has(tok.value)) {
        throw new Error(
          `Provider '${providerId}' (antigravity) extraArgs contains '${tok.raw}', conflicting with access='${access}'. Move '--mode ${tok.value}' into 'writeArgs'.`
        );
      }
      if (tok.flag === "--settings") {
        throw new Error(
          `Provider '${providerId}' (antigravity) extraArgs contains '${tok.raw}', conflicting with access='${access}' (SimpleFlow manages '--settings' permissions for non-write access). Move '--settings' into 'writeArgs' if it is only for write steps.`
        );
      }
    }
    return {
      accessArgs: ["--settings", access === "none" ? AGY_NONE_SETTINGS : buildAgyReadonlySettings(cwd)],
      effectiveExtraArgs: [...extraArgs],
    };
  }

  const combinedWrite = [...extraArgs, ...writeArgs];
  const writeTokens = scanCliFlagTokens(combinedWrite);
  const hasWriteModeOrSkip = writeTokens.some(
    (t) => t.flag === "--mode" || t.flag === "--dangerously-skip-permissions"
  );
  return {
    accessArgs: hasWriteModeOrSkip ? [] : ["--mode", "auto"],
    effectiveExtraArgs: combinedWrite,
  };
}

export class AntigravityCliDriver implements ProviderDriver {
  readonly kind = "antigravity";
  readonly capabilities: DriverCapabilities = {
    tier: "cli",
    supportsResume: true,
    supportsFork: false,
    supportsStreaming: true,
    // --settings permission policy + prompt constraint for none/readonly
    supportedAccess: ["none", "readonly", "write"],
  };

  constructor(
    readonly id: string = "antigravity",
    private readonly config?: Partial<CliProviderConfig>
  ) {}

  validateAccess(access: NodeAccess): void {
    resolveAgyAccessArgs(this.id, access, this.config?.extraArgs, this.config?.writeArgs);
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const effectiveAccess: NodeAccess = req.access ?? (req.readonly ? "readonly" : "write");
    const { accessArgs, effectiveExtraArgs } = resolveAgyAccessArgs(
      this.id,
      effectiveAccess,
      this.config?.extraArgs,
      this.config?.writeArgs,
      req.cwd
    );

    const bin = this.config?.bin ?? process.env.AGY_BIN ?? "agy";
    const args: string[] = ["--output-format", "stream-json"];
    const model = req.model ?? this.config?.model;
    if (model) args.push("--model", model);

    const degradedFromFork = req.sessionMode === "fork";
    let prompt = req.prompt;
    if (req.sessionMode === "resume" && req.sessionId) {
      args.push("--resume", req.sessionId);
    } else if (degradedFromFork) {
      prompt = buildForkDegradePrompt(prompt, req.resumeSummary);
    }

    if (effectiveAccess === "none") {
      prompt = `NO-EDIT CONSTRAINT: Do NOT modify any files or run mutating commands.\n\n${prompt}`;
    } else {
      prompt = applyReadonlyPromptConstraint(prompt, effectiveAccess);
    }

    args.push(...accessArgs, ...effectiveExtraArgs);

    const res = await spawnStreamingCli({
      bin,
      args,
      cwd: req.cwd,
      stdin: prompt,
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
          providerKind: "antigravity",
          providerLabel: "Antigravity",
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
        })
      );
    }

    const parsed = parseAgyStreamJson(res.stdout);
    if (parsed.errorStatus) {
      throw new Error(`Antigravity CLI returned status '${parsed.errorStatus}': ${parsed.text || res.stdout.trim()}`);
    }
    if (parsed.deniedActions.length > 0 && !parsed.text) {
      const stderrSnippet = formatStderrSnippet(res.stderr);
      const suffix = stderrSnippet ? ` (stderr: ${stderrSnippet})` : "";
      throw new Error(
        `Antigravity CLI produced no response because tool permission was denied in headless mode: [${parsed.deniedActions.join(", ")}].${suffix}`
      );
    }

    const text = resolveStructuredCliText({
      providerLabel: "Antigravity",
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
