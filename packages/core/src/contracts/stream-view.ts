import type { RunEvent } from "./run.js";

export type NormalizedStreamKind =
  | "tool"
  | "cmd"
  | "thinking"
  | "assistant"
  | "stderr"
  | "info"
  | "raw";

export interface NormalizedStreamEntry {
  id?: string;
  kind: NormalizedStreamKind;
  label: string;
  detail?: string;
  raw?: string;
  ts?: string;
  stepId?: string;
  attempt?: number;
  status?: "started" | "completed";
}

export interface StepStreamProjection {
  attempts: number[];
  activeAttempt: number;
  entries: NormalizedStreamEntry[];
  rawLines: string[];
  hasStructuredAssistantText: boolean;
}

function truncateText(text: string, maxLen = 140): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1)}…`;
}

function summarizeToolInput(name: string, input: unknown): { kind: "tool" | "cmd"; label: string; detail?: string } {
  const lower = name.toLowerCase();
  const obj = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;

  if (lower === "bash" || lower.includes("shell") || lower.includes("command")) {
    const cmd = typeof obj?.command === "string" ? obj.command : typeof obj?.cmd === "string" ? obj.cmd : "";
    return {
      kind: "cmd",
      label: cmd ? truncateText(cmd, 120) : name,
      detail: cmd || (obj ? JSON.stringify(obj) : undefined),
    };
  }

  const target =
    (typeof obj?.file_path === "string" && obj.file_path) ||
    (typeof obj?.path === "string" && obj.path) ||
    (typeof obj?.pattern === "string" && obj.pattern) ||
    (typeof obj?.query === "string" && obj.query) ||
    (typeof obj?.url === "string" && obj.url) ||
    "";

  return {
    kind: "tool",
    label: target ? `${name} ${truncateText(target, 100)}` : name,
    detail: obj ? JSON.stringify(obj) : undefined,
  };
}

function parseClaudeLine(evt: Record<string, unknown>, raw: string, ts?: string): NormalizedStreamEntry[] | null {
  const type = evt.type;
  if (type === "system") {
    if (evt.subtype === "init") {
      const model = typeof evt.model === "string" ? evt.model : "";
      const tools = Array.isArray(evt.tools) ? evt.tools.length : undefined;
      const parts = [model && `model=${model}`, tools !== undefined && `tools=${tools}`].filter(Boolean);
      return [{ kind: "info", label: parts.length > 0 ? `Session init (${parts.join(", ")})` : "Session initialized", raw, ts }];
    }
    if (typeof evt.subtype === "string") return [];
  }

  if (type === "assistant" && evt.message && typeof evt.message === "object") {
    const msg = evt.message as Record<string, unknown>;
    const content = Array.isArray(msg.content) ? msg.content : [];
    const out: NormalizedStreamEntry[] = [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const rec = block as Record<string, unknown>;
      if (rec.type === "tool_use" && typeof rec.name === "string") {
        const summary = summarizeToolInput(rec.name, rec.input);
        out.push({
          id: typeof rec.id === "string" ? rec.id : undefined,
          kind: summary.kind,
          label: summary.label,
          detail: summary.detail,
          raw,
          ts,
          status: "started",
        });
      } else if (rec.type === "thinking" && typeof rec.thinking === "string" && rec.thinking.trim()) {
        out.push({
          kind: "thinking",
          label: truncateText(rec.thinking, 120),
          detail: rec.thinking.trim(),
          raw,
          ts,
        });
      } else if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
        out.push({
          kind: "assistant",
          label: truncateText(rec.text, 140),
          detail: rec.text,
          raw,
          ts,
        });
      }
    }
    return out;
  }

  if (type === "user" && evt.message && typeof evt.message === "object") {
    // Tool result frames are noisy; skip unless error
    const msg = evt.message as Record<string, unknown>;
    const content = Array.isArray(msg.content) ? msg.content : [];
    const errs: NormalizedStreamEntry[] = [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const rec = block as Record<string, unknown>;
      if (rec.type === "tool_result" && rec.is_error === true) {
        const text = typeof rec.content === "string" ? rec.content : JSON.stringify(rec.content);
        errs.push({
          id: typeof rec.tool_use_id === "string" ? rec.tool_use_id : undefined,
          kind: "stderr",
          label: `Tool error: ${truncateText(text, 120)}`,
          detail: text,
          raw,
          ts,
        });
      }
    }
    return errs;
  }

  if (type === "result") {
    const durationMs = typeof evt.duration_ms === "number" ? evt.duration_ms : undefined;
    if (evt.is_error === true) {
      const errs = Array.isArray(evt.errors) ? evt.errors.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).filter(Boolean).join("; ") : "";
      const msg = (typeof evt.result === "string" && evt.result.trim()) || errs || "CLI error";
      return [{ kind: "stderr", label: truncateText(msg, 140), detail: msg, raw, ts }];
    }
    if (durationMs !== undefined) {
      return [{ kind: "info", label: `Finished in ${(durationMs / 1000).toFixed(1)}s`, raw, ts, status: "completed" }];
    }
    return [];
  }

  return null;
}

function parseCodexLine(evt: Record<string, unknown>, raw: string, ts?: string): NormalizedStreamEntry[] | null {
  const type = evt.type;
  if (type === "thread.started" && typeof evt.thread_id === "string") {
    return [{ kind: "info", label: `Thread started (${evt.thread_id.slice(0, 12)})`, raw, ts }];
  }

  if ((type === "item.started" || type === "item.completed") && evt.item && typeof evt.item === "object") {
    const item = evt.item as Record<string, unknown>;
    const itemId = typeof item.id === "string" ? item.id : undefined;
    const itemType = item.type;
    const status = type === "item.started" ? "started" : "completed";

    if (itemType === "command_execution") {
      const cmd = typeof item.command === "string" ? item.command : "shell command";
      const exitCode = typeof item.exit_code === "number" ? item.exit_code : undefined;
      const suffix = status === "completed" && exitCode !== undefined ? ` (exit ${exitCode})` : "";
      const out = typeof item.aggregated_output === "string" ? item.aggregated_output : undefined;
      return [
        {
          id: itemId,
          kind: "cmd",
          label: `${truncateText(cmd, 110)}${suffix}`,
          detail: out ? `${cmd}\n${out}` : cmd,
          raw,
          ts,
          status,
        },
      ];
    }

    if (itemType === "reasoning" && typeof item.text === "string" && item.text.trim()) {
      return [
        {
          id: itemId,
          kind: "thinking",
          label: truncateText(item.text, 120),
          detail: item.text.trim(),
          raw,
          ts,
          status,
        },
      ];
    }

    if (itemType === "file_change") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes
        .map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>).path : undefined))
        .filter((p): p is string => typeof p === "string");
      return [
        {
          id: itemId,
          kind: "tool",
          label: paths.length > 0 ? `File change: ${truncateText(paths.join(", "), 100)}` : "File change",
          detail: JSON.stringify(changes),
          raw,
          ts,
          status,
        },
      ];
    }

    if (itemType === "mcp_tool_call") {
      const server = typeof item.server === "string" ? item.server : "mcp";
      const tool = typeof item.tool === "string" ? item.tool : "call";
      return [
        {
          id: itemId,
          kind: "tool",
          label: `${server}.${tool}`,
          detail: item.arguments ? JSON.stringify(item.arguments) : undefined,
          raw,
          ts,
          status,
        },
      ];
    }

    if (itemType === "agent_message" && typeof item.text === "string" && item.text.trim()) {
      return [
        {
          id: itemId,
          kind: "assistant",
          label: truncateText(item.text, 140),
          detail: item.text,
          raw,
          ts,
          status,
        },
      ];
    }

    return [];
  }

  if (type === "turn.started" || type === "turn.completed") {
    return [];
  }

  return null;
}

function parseDshLine(evt: Record<string, unknown>, raw: string, ts?: string): NormalizedStreamEntry[] | null {
  const type = evt.type;
  if (type === "session" && typeof evt.sessionId === "string") {
    return [{ kind: "info", label: `Session started (${evt.sessionId.slice(0, 16)})`, raw, ts }];
  }
  if (type === "thinking" && typeof evt.text === "string") {
    return evt.text.trim()
      ? [{ kind: "thinking", label: truncateText(evt.text, 120), detail: evt.text.trim(), raw, ts }]
      : [];
  }
  if (type === "tool_call" && typeof evt.tool === "string") {
    const summary = summarizeToolInput(evt.tool, evt.input);
    return [{ id: typeof evt.callId === "string" ? evt.callId : undefined, ...summary, raw, ts, status: "started" }];
  }
  if (type === "tool_result" && typeof evt.callId === "string") {
    if (evt.status === "error" || evt.error) {
      const errObj = evt.error && typeof evt.error === "object" ? (evt.error as Record<string, unknown>) : undefined;
      const msg =
        (typeof errObj?.reason === "string" && errObj.reason) ||
        (typeof errObj?.code === "string" && errObj.code) ||
        (typeof evt.result === "string" && evt.result) ||
        "tool failed";
      return [{ id: evt.callId, kind: "stderr", label: `Tool error: ${truncateText(msg, 120)}`, detail: msg, raw, ts }];
    }
    return [];
  }
  if (type === "text" && typeof evt.text === "string") {
    return evt.text.trim()
      ? [{ kind: "assistant", label: truncateText(evt.text, 140), detail: evt.text, raw, ts }]
      : [];
  }
  if (type === "status" && typeof evt.phase === "string") {
    return [];
  }
  if (type === "final" && "reason" in evt) {
    const reason = evt.reason && typeof evt.reason === "object" ? (evt.reason as Record<string, unknown>) : undefined;
    if (reason?.kind === "error") {
      const errObj = reason.error && typeof reason.error === "object" ? (reason.error as Record<string, unknown>) : undefined;
      const msg = (typeof errObj?.message === "string" && errObj.message) || "DSH turn failed";
      return [{ kind: "stderr", label: truncateText(msg, 140), detail: msg, raw, ts }];
    }
    if (typeof evt.text === "string" && evt.text.trim()) {
      return [{ kind: "assistant", label: truncateText(evt.text, 140), detail: evt.text, raw, ts, status: "completed" }];
    }
    return [];
  }
  if (type === "error" && typeof evt.message === "string") {
    return [{ kind: "stderr", label: truncateText(evt.message, 140), detail: evt.message, raw, ts }];
  }
  return null;
}

export function parseStreamLine(
  line: string,
  stream: "stdout" | "stderr" | "assistant",
  ts?: string
): NormalizedStreamEntry[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  if (stream === "stderr") {
    return [{ kind: "stderr", label: truncateText(trimmed, 140), detail: trimmed, raw: line, ts }];
  }

  if (stream === "assistant") {
    return [{ kind: "assistant", label: truncateText(trimmed, 140), detail: trimmed, raw: line, ts }];
  }

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const claude = parseClaudeLine(rec, line, ts);
        if (claude !== null) return claude;
        const codex = parseCodexLine(rec, line, ts);
        if (codex !== null) return codex;
        const dsh = parseDshLine(rec, line, ts);
        if (dsh !== null) return dsh;
        if (typeof rec.text === "string" && rec.text.trim()) {
          return [{ kind: "assistant", label: truncateText(rec.text, 140), detail: rec.text, raw: line, ts }];
        }
        return [{ kind: "raw", label: truncateText(trimmed, 120), raw: line, ts }];
      }
    } catch {
      // Fall through to raw text
    }
  }

  return [{ kind: "raw", label: truncateText(trimmed, 140), detail: trimmed, raw: line, ts }];
}

export class LineStreamNormalizer {
  private readonly buffers = new Map<string, string>();
  private readonly structuredAssistantSteps = new Set<string>();

  push(
    stepId: string,
    stream: "stdout" | "stderr" | "assistant",
    chunk: string,
    ts?: string
  ): NormalizedStreamEntry[] {
    if (stream === "assistant") {
      if (this.structuredAssistantSteps.has(stepId)) {
        return [];
      }
      return parseStreamLine(chunk, "assistant", ts).map((e) => ({ ...e, stepId }));
    }

    const key = `${stepId}:${stream}`;
    const combined = (this.buffers.get(key) ?? "") + chunk;
    const lines = combined.split(/\r?\n/);
    this.buffers.set(key, lines.pop() ?? "");

    const out: NormalizedStreamEntry[] = [];
    for (const line of lines) {
      const entries = parseStreamLine(line, stream, ts);
      for (const entry of entries) {
        if (entry.kind === "assistant") {
          this.structuredAssistantSteps.add(stepId);
        }
        out.push({ ...entry, stepId });
      }
    }
    return out;
  }

  flush(stepId: string, ts?: string): NormalizedStreamEntry[] {
    const out: NormalizedStreamEntry[] = [];
    for (const stream of ["stdout", "stderr"] as const) {
      const key = `${stepId}:${stream}`;
      const rem = this.buffers.get(key);
      if (rem && rem.trim()) {
        for (const entry of parseStreamLine(rem, stream, ts)) {
          out.push({ ...entry, stepId });
        }
      }
      this.buffers.delete(key);
    }
    return out;
  }

  resetStep(stepId: string): void {
    this.buffers.delete(`${stepId}:stdout`);
    this.buffers.delete(`${stepId}:stderr`);
    this.structuredAssistantSteps.delete(stepId);
  }
}

export function normalizeRunEventsForStep(
  events: RunEvent[],
  stepId: string,
  requestedAttempt?: number
): StepStreamProjection {
  const attemptBuckets = new Map<number, { entries: NormalizedStreamEntry[]; rawLines: string[]; hasStructured: boolean }>();
  let currentAttempt = 0;
  const normalizer = new LineStreamNormalizer();

  const ensureBucket = (attempt: number) => {
    let bucket = attemptBuckets.get(attempt);
    if (!bucket) {
      bucket = { entries: [], rawLines: [], hasStructured: false };
      attemptBuckets.set(attempt, bucket);
    }
    return bucket;
  };

  const upsertEntry = (bucket: { entries: NormalizedStreamEntry[]; hasStructured: boolean }, entry: NormalizedStreamEntry) => {
    if (entry.kind === "assistant") bucket.hasStructured = true;
    if (entry.id) {
      const existingIdx = bucket.entries.findIndex((e) => e.id === entry.id && e.kind === entry.kind);
      if (existingIdx >= 0) {
        bucket.entries[existingIdx] = { ...bucket.entries[existingIdx], ...entry };
        return;
      }
    }
    bucket.entries.push(entry);
  };

  for (const evt of events) {
    if (evt.type === "step.started" && evt.stepId === stepId) {
      if (currentAttempt > 0) {
        const flushed = normalizer.flush(stepId, evt.ts);
        const prevBucket = ensureBucket(currentAttempt);
        for (const e of flushed) upsertEntry(prevBucket, { ...e, attempt: currentAttempt });
      }
      currentAttempt = evt.iteration ?? currentAttempt + 1;
      normalizer.resetStep(stepId);
      ensureBucket(currentAttempt);
      continue;
    }

    if (evt.type === "step.stream" && evt.stepId === stepId) {
      if (currentAttempt === 0) currentAttempt = 1;
      const bucket = ensureBucket(currentAttempt);
      if (evt.stream !== "assistant") {
        bucket.rawLines.push(evt.chunk);
      }
      const parsed = normalizer.push(stepId, evt.stream, evt.chunk, evt.ts);
      for (const e of parsed) {
        upsertEntry(bucket, { ...e, attempt: currentAttempt });
      }
      continue;
    }

    if ((evt.type === "step.completed" || evt.type === "step.failed") && evt.stepId === stepId) {
      if (currentAttempt > 0) {
        const bucket = ensureBucket(currentAttempt);
        for (const e of normalizer.flush(stepId, evt.ts)) {
          upsertEntry(bucket, { ...e, attempt: currentAttempt });
        }
      }
    }
  }

  if (currentAttempt > 0) {
    const bucket = ensureBucket(currentAttempt);
    for (const e of normalizer.flush(stepId)) {
      upsertEntry(bucket, { ...e, attempt: currentAttempt });
    }
  }

  const attempts = [...attemptBuckets.keys()].sort((a, b) => a - b);
  const activeAttempt =
    requestedAttempt !== undefined && attemptBuckets.has(requestedAttempt)
      ? requestedAttempt
      : attempts[attempts.length - 1] ?? 1;
  const active = attemptBuckets.get(activeAttempt);

  return {
    attempts,
    activeAttempt,
    entries: active?.entries ?? [],
    rawLines: active?.rawLines ?? [],
    hasStructuredAssistantText: active?.hasStructured ?? false,
  };
}
