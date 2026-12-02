import { spawn } from "node:child_process";
import type { StreamChunk } from "./types.js";

export interface SpawnCliOptions {
  bin: string;
  args: string[];
  cwd: string;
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
    const child = spawn(opts.bin, opts.args, {
      cwd: opts.cwd,
      env: mergedEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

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

    child.stdout.on("data", (buf: Buffer) => flushLines("stdout", buf));
    child.stderr.on("data", (buf: Buffer) => flushLines("stderr", buf));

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

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface PostJsonOptions {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  providerLabel: string;
}

export async function postJsonFetch(opts: PostJsonOptions): Promise<unknown> {
  const fetchFn = opts.fetchImpl ?? (globalThis.fetch as FetchLike);
  if (typeof fetchFn !== "function") {
    throw new Error("Global fetch is unavailable in this runtime.");
  }

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const timer = setTimeout(() => controller.abort(new Error("Request timeout")), timeoutMs);

  const forwardAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      throw new Error(`${opts.providerLabel} request aborted.`);
    }
    opts.signal.addEventListener("abort", forwardAbort, { once: true });
  }

  try {
    const resp = await fetchFn(opts.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...opts.headers,
      },
      body: JSON.stringify(opts.body),
      signal: controller.signal,
    });

    const rawText = await resp.text();
    if (!resp.ok) {
      throw new Error(`${opts.providerLabel} API returned HTTP ${resp.status}: ${rawText.slice(0, 500)}`);
    }
    return JSON.parse(rawText) as unknown;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", forwardAbort);
  }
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

export function resolveApiKey(apiKeyEnv: string | undefined, fallbackEnvs: string[], label: string): string {
  const candidates = [apiKeyEnv, ...fallbackEnvs].filter((v): v is string => Boolean(v));
  for (const envName of candidates) {
    const val = process.env[envName];
    if (val && val.trim().length > 0) {
      return val.trim();
    }
  }
  throw new Error(
    `Missing API key for ${label}. Export one of [${candidates.join(", ")}] in your shell environment (SimpleFlow does not auto-load .env files).`
  );
}
