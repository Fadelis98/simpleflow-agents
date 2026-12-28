import { spawn } from "node:child_process";
import type { StreamChunk } from "./types.js";

export interface SpawnCliOptions {
  bin: string;
  args: string[];
  cwd: string;
  stdin?: string;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  onLine?: (stream: "stdout" | "stderr", line: string) => void;
}

export function extractSessionIdFromLine(line: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const evt = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof evt.session_id === "string" && evt.session_id.length > 0) return evt.session_id;
    if (typeof evt.thread_id === "string" && evt.thread_id.length > 0) return evt.thread_id;
    if (typeof evt.conversation_id === "string" && evt.conversation_id.length > 0) return evt.conversation_id;
    if (evt.type === "session" && typeof evt.id === "string" && evt.id.length > 0) return evt.id;
    if (typeof evt.sessionId === "string" && evt.sessionId.length > 0) return evt.sessionId;
  } catch {
    return undefined;
  }
  return undefined;
}

export interface SpawnCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export function spawnStreamingCli(opts: SpawnCliOptions): Promise<SpawnCliResult> {
  const start = Date.now();
  const timeoutMs = opts.timeoutMs ?? 0;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 0;

  return new Promise((resolve, reject) => {
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...opts.env };
    for (const [key, value] of Object.entries(mergedEnv)) {
      if (value === undefined) delete mergedEnv[key];
    }
    const hasStdin = opts.stdin !== undefined;
    const child = spawn(opts.bin, opts.args, {
      cwd: opts.cwd,
      env: mergedEnv,
      stdio: hasStdin ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
    });

    if (hasStdin && child.stdin) {
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED") return;
        finishReject(err);
      });
      child.once("spawn", () => {
        if (!settled && !child.killed) {
          child.stdin?.end(opts.stdin, "utf8");
        }
      });
    }

    let stdout = "";
    let stderr = "";
    let stdoutBuf = "";
    let stderrBuf = "";
    let settled = false;
    let lastActivityAt = start;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      opts.signal?.removeEventListener("abort", onAbort);
      reject(err);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      finishReject(new Error(`Provider CLI '${opts.bin}' aborted by caller.`));
    };

    const resetIdleTimer = () => {
      if (idleTimeoutMs <= 0) return;
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        child.kill("SIGTERM");
        finishReject(
          new Error(`Provider CLI '${opts.bin}' idle-timed out after ${idleTimeoutMs}ms with no output.`)
        );
      }, idleTimeoutMs);
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        child.kill("SIGTERM");
        const idleAgoMs = Date.now() - lastActivityAt;
        finishReject(
          new Error(`Provider CLI '${opts.bin}' timed out after ${timeoutMs}ms (last output ${idleAgoMs}ms ago).`)
        );
      }, timeoutMs);
    }

    resetIdleTimer();

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
        return;
      }
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    const flushLines = (stream: "stdout" | "stderr", chunk: Buffer) => {
      lastActivityAt = Date.now();
      resetIdleTimer();
      const text = chunk.toString("utf8");
      if (stream === "stdout") {
        stdout += text;
        stdoutBuf += text;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length > 0) opts.onLine?.("stdout", line);
        }
      } else {
        stderr += text;
        stderrBuf += text;
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length > 0) opts.onLine?.("stderr", line);
        }
      }
    };

    child.stdout?.on("data", (buf: Buffer) => flushLines("stdout", buf));
    child.stderr?.on("data", (buf: Buffer) => flushLines("stderr", buf));

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        finishReject(
          new Error(
            `Provider binary '${opts.bin}' not found in PATH. Configure its path in ~/.simpleflow/config.yaml (or <repo>/.simpleflow/config.yaml) or export its *_BIN environment variable.`
          )
        );
      } else {
        finishReject(err);
      }
    });

    child.on("close", (code) => {
      if (settled) return;
      if (stdoutBuf.length > 0) opts.onLine?.("stdout", stdoutBuf);
      if (stderrBuf.length > 0) opts.onLine?.("stderr", stderrBuf);
      settled = true;
      clearTimers();
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
        durationMs: Date.now() - start,
      });
    });
  });
}

export function extractJsonFromText(text: string): unknown | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Try fenced code block extraction
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim()) as unknown;
    } catch {
      return undefined;
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function buildForkDegradePrompt(prompt: string, resumeSummary?: string): string {
  const summary = resumeSummary?.trim() || "(no summary available from source session)";
  return [
    "## Forked Context Summary (degraded to fresh session)",
    summary,
    "---",
    prompt,
  ].join("\n\n");
}

export function emitAssistantStream(
  onStream: ((chunk: StreamChunk) => void) | undefined,
  text: string
): void {
  if (!onStream || !text) return;
  onStream({ stream: "assistant", chunk: text });
}

export function formatStderrSnippet(stderr: string, maxChars = 400): string {
  const trimmed = stderr.trim();
  if (!trimmed) return "";
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars)}…`;
}

export function formatTailSnippet(text: string, maxChars = 1500): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed.length <= maxChars ? trimmed : `…${trimmed.slice(-maxChars)}`;
}

export type CliErrorProviderKind = "codex" | "claude" | "antigravity" | "pi" | "dsh" | "qwen";

function asJsonRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractErrorFieldText(value: unknown): string | undefined {
  const direct = nonEmptyStr(value);
  if (direct) return direct;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const part = extractErrorFieldText(item);
      if (part && !parts.includes(part)) parts.push(part);
    }
    return parts.length > 0 ? parts.join("; ") : undefined;
  }
  const rec = asJsonRecord(value);
  if (!rec) return undefined;
  return (
    nonEmptyStr(rec.message) ??
    extractErrorFieldText(rec.error) ??
    nonEmptyStr(rec.detail) ??
    nonEmptyStr(rec.code)
  );
}

function extractDeniedActionNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const entry of raw) {
    let name = nonEmptyStr(entry) ?? "";
    if (!name) {
      const rec = asJsonRecord(entry);
      if (rec) name = nonEmptyStr(rec.action) ?? nonEmptyStr(rec.display_name) ?? "";
    }
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function pushUnique(target: string[], message: string | undefined): void {
  if (!message) return;
  if (!target.includes(message)) target.push(message);
}

export function extractStructuredCliError(providerKind: CliErrorProviderKind, stdout: string): string | undefined {
  const primary: string[] = [];
  const secondary: string[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let evt: Record<string, unknown> | undefined;
    try {
      evt = asJsonRecord(JSON.parse(line) as unknown);
    } catch {
      continue;
    }
    if (!evt) continue;

    if (providerKind === "codex") {
      if (evt.type === "turn.failed") {
        pushUnique(primary, extractErrorFieldText(evt.error) ?? nonEmptyStr(evt.message));
      } else if (asJsonRecord(evt.payload)?.type === "task_complete") {
        pushUnique(primary, extractErrorFieldText(asJsonRecord(evt.payload)?.error));
      } else if (evt.type === "error") {
        pushUnique(secondary, nonEmptyStr(evt.message) ?? extractErrorFieldText(evt.error));
      } else {
        pushUnique(secondary, extractErrorFieldText(evt.error));
      }
    } else if (providerKind === "claude" || providerKind === "qwen") {
      if (evt.type === "result" && evt.is_error === true) {
        const parts: string[] = [];
        const resText = nonEmptyStr(evt.result);
        const errList = extractErrorFieldText(evt.errors);
        if (resText) parts.push(resText);
        if (errList && !parts.some((p) => p.includes(errList))) parts.push(errList);
        pushUnique(primary, parts.length > 0 ? parts.join("; ") : extractErrorFieldText(evt.error));
      } else if (evt.type === "error") {
        pushUnique(secondary, extractErrorFieldText(evt.error) ?? nonEmptyStr(evt.message));
      } else {
        pushUnique(secondary, extractErrorFieldText(evt.error));
      }
    } else if (providerKind === "antigravity") {
      const res = asJsonRecord(evt.result);
      if (res) {
        const status = nonEmptyStr(res.status);
        const denied = extractDeniedActionNames(res.denied_actions);
        const deniedNote = denied.length > 0 ? `denied actions: [${denied.join(", ")}]` : undefined;
        if (status && status !== "SUCCESS") {
          const detail = nonEmptyStr(res.response) ?? extractErrorFieldText(res.error) ?? nonEmptyStr(res.message);
          const base = detail ? `status '${status}': ${detail}` : `status '${status}'`;
          pushUnique(primary, deniedNote ? `${base} (${deniedNote})` : base);
        } else if (deniedNote) {
          pushUnique(primary, deniedNote);
        } else {
          pushUnique(secondary, extractErrorFieldText(res.error));
        }
      }
      pushUnique(secondary, evt.type === "error" ? (extractErrorFieldText(evt.error) ?? nonEmptyStr(evt.message)) : extractErrorFieldText(evt.error));
    } else if (providerKind === "dsh") {
      const reason = asJsonRecord(evt.reason);
      const reasonErr = reason?.kind === "error" ? extractErrorFieldText(reason.error) : undefined;
      const reasonCode = reason?.kind === "error" ? nonEmptyStr(asJsonRecord(reason.error)?.code) : undefined;
      const reasonMsg = reasonErr && reasonCode && !reasonErr.includes(reasonCode) ? `${reasonCode}: ${reasonErr}` : reasonErr;
      if (evt.type === "final" && reason?.kind === "error") {
        pushUnique(primary, reasonMsg ?? "turn failed");
      } else if (evt.type === "error") {
        pushUnique(primary, nonEmptyStr(evt.message) ?? extractErrorFieldText(evt.error));
      } else if (evt.type === "status" && reason?.kind === "error") {
        pushUnique(secondary, reasonMsg);
      } else {
        pushUnique(secondary, extractErrorFieldText(evt.error));
      }
    } else {
      if (evt.type === "error") {
        pushUnique(primary, nonEmptyStr(evt.message) ?? extractErrorFieldText(evt.error));
      } else if (nonEmptyStr(evt.errorMessage)) {
        pushUnique(primary, nonEmptyStr(evt.errorMessage));
      } else if (nonEmptyStr(asJsonRecord(evt.message)?.errorMessage)) {
        pushUnique(primary, nonEmptyStr(asJsonRecord(evt.message)?.errorMessage));
      } else {
        pushUnique(secondary, extractErrorFieldText(evt.error));
      }
    }
  }

  if (primary.length > 0) return primary.slice(-2).join("; ");
  if (secondary.length > 0) return secondary[secondary.length - 1];
  return undefined;
}

export function formatCliExitError(opts: {
  providerKind: CliErrorProviderKind;
  providerLabel: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}): string {
  const prefix = `${opts.providerLabel} CLI exited with code ${opts.exitCode}`;
  const structured = extractStructuredCliError(opts.providerKind, opts.stdout);
  if (structured) {
    const primaryMsg = formatTailSnippet(structured, 1500);
    const stderrTail = formatTailSnippet(opts.stderr, 400);
    const isDuplicate =
      stderrTail.length > 0 &&
      (primaryMsg.toLowerCase().includes(stderrTail.toLowerCase()) ||
        stderrTail.toLowerCase().includes(primaryMsg.toLowerCase()));
    const suffix = stderrTail && !isDuplicate ? ` (stderr: ${stderrTail})` : "";
    return `${prefix}: ${primaryMsg}${suffix}`;
  }
  const fallback = formatTailSnippet(opts.stderr, 1500) || formatTailSnippet(opts.stdout, 1500);
  return fallback ? `${prefix}: ${fallback}` : `${prefix}: (no output)`;
}

export function resolveStructuredCliText(opts: {
  providerLabel: string;
  parsedText: string;
  eventsCount: number;
  stdout: string;
  stderr: string;
}): string {
  if (opts.parsedText) return opts.parsedText;
  if (opts.eventsCount > 0) {
    const stderrSnippet = formatStderrSnippet(opts.stderr);
    const suffix = stderrSnippet ? ` (stderr: ${stderrSnippet})` : "";
    throw new Error(`${opts.providerLabel} CLI completed without producing any assistant response.${suffix}`);
  }
  return opts.stdout.trim();
}

export interface CliFlagToken {
  flag: string;
  value?: string;
  raw: string;
}

export function scanCliFlagTokens(args: string[]): CliFlagToken[] {
  const out: CliFlagToken[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (!token.startsWith("-")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      out.push({
        flag: token.slice(0, eqIdx),
        value: token.slice(eqIdx + 1),
        raw: token,
      });
    } else {
      const next = args[i + 1];
      const hasValue = next !== undefined && !next.startsWith("-");
      out.push({
        flag: token,
        value: hasValue ? next : undefined,
        raw: hasValue ? `${token} ${next}` : token,
      });
      if (hasValue) i += 1;
    }
  }
  return out;
}

export type GitWorkspaceSnapshotResult =
  | { status: "ok"; snapshot: string }
  | { status: "not_git" }
  | { status: "error"; message: string };

export async function captureGitWorkspaceState(cwd: string): Promise<GitWorkspaceSnapshotResult> {
  try {
    const res = await spawnStreamingCli({
      bin: "git",
      args: ["status", "--porcelain"],
      cwd,
      timeoutMs: 5_000,
      env: {
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_INDEX_FILE: undefined,
        GIT_COMMON_DIR: undefined,
        GIT_OBJECT_DIRECTORY: undefined,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
      },
    });
    if (res.exitCode === 0) {
      return { status: "ok", snapshot: res.stdout.trim() };
    }
    const errText = (res.stderr || res.stdout).trim();
    if (/not a git repository/i.test(errText)) {
      return { status: "not_git" };
    }
    return { status: "error", message: errText || `git status exited with code ${res.exitCode}` };
  } catch (err) {
    return { status: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

export async function captureGitDirtySnapshot(cwd: string): Promise<string | null> {
  const state = await captureGitWorkspaceState(cwd);
  return state.status === "ok" ? state.snapshot : null;
}

export const READONLY_WORKSPACE_CONSTRAINT =
  "READ-ONLY CONSTRAINT: Do NOT modify, create, or delete any files in the target repository workspace. Any temporary writes, scripts, or probes must live strictly inside /tmp.";

export function applyReadonlyPromptConstraint(prompt: string, access: "none" | "readonly" | "write"): string {
  if (access !== "readonly") return prompt;
  return `${READONLY_WORKSPACE_CONSTRAINT}\n\n${prompt}`;
}
