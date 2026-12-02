import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  watch,
  type FSWatcher,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { RunEventSchema, type RunEvent } from "@simpleflow/core";

export interface IndexedRunEvent {
  event: RunEvent;
  endOffset: number;
}

export interface IncrementalReadResult {
  events: IndexedRunEvent[];
  nextOffset: number;
  warnings: string[];
}

export function readEventsIncremental(
  eventsFile: string,
  fromOffset = 0
): IncrementalReadResult {
  if (!existsSync(eventsFile)) {
    return { events: [], nextOffset: 0, warnings: [] };
  }

  const fd = openSync(eventsFile, "r");
  try {
    const stat = fstatSync(fd);
    let cursor = fromOffset;
    if (cursor < 0 || stat.size < cursor) {
      cursor = 0;
    }
    const remaining = stat.size - cursor;
    if (remaining <= 0) {
      return { events: [], nextOffset: cursor, warnings: [] };
    }

    const buf = Buffer.allocUnsafe(remaining);
    let totalRead = 0;
    while (totalRead < remaining) {
      const n = readSync(fd, buf, totalRead, remaining - totalRead, cursor + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }

    const slice = buf.subarray(0, totalRead);
    const events: IndexedRunEvent[] = [];
    const warnings: string[] = [];

    let lineStart = 0;
    let lastCompleteOffset = cursor;
    for (let i = 0; i < slice.length; i += 1) {
      if (slice[i] === 0x0a) {
        const lineEnd = i;
        const nextLineStart = i + 1;
        const endOffset = cursor + nextLineStart;
        const rawLine = slice.subarray(lineStart, lineEnd).toString("utf8").trim();
        lineStart = nextLineStart;
        lastCompleteOffset = endOffset;

        if (!rawLine) continue;
        try {
          const parsed = RunEventSchema.parse(JSON.parse(rawLine) as unknown);
          events.push({ event: parsed, endOffset });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(`Malformed event in ${eventsFile} ending at byte ${endOffset}: ${msg}`);
        }
      }
    }

    return {
      events,
      nextOffset: lastCompleteOffset,
      warnings,
    };
  } finally {
    closeSync(fd);
  }
}

interface ActiveRunTailer {
  eventsFile: string;
  subscribers: Map<ServerResponse, { offset: number; cleanup: () => void }>;
  watcher?: FSWatcher;
  pollTimer: ReturnType<typeof setInterval>;
}

function writeSseFrame(res: ServerResponse, indexed: IndexedRunEvent): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(
      `id: ${indexed.endOffset}\nevent: ${indexed.event.type}\ndata: ${JSON.stringify(indexed.event)}\n\n`
    );
    return true;
  } catch {
    return false;
  }
}

function parseLastEventId(req: IncomingMessage): number {
  const raw = req.headers["last-event-id"];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return 0;
  const parsed = Number.parseInt(val.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export class RunStreamManager {
  private readonly tailers = new Map<string, ActiveRunTailer>();

  private getOrCreateTailer(runId: string, eventsFile: string): ActiveRunTailer {
    const existing = this.tailers.get(runId);
    if (existing && existing.eventsFile === eventsFile) {
      return existing;
    }
    if (existing) {
      this.disposeTailer(runId, existing);
    }

    const tailer: ActiveRunTailer = {
      eventsFile,
      subscribers: new Map(),
      pollTimer: setInterval(() => this.flushRun(runId), 350),
    };
    tailer.pollTimer.unref();

    const dir = dirname(eventsFile);
    if (existsSync(dir)) {
      try {
        tailer.watcher = watch(dir, (_eventType, filename) => {
          if (!filename || filename === "events.jsonl") {
            this.flushRun(runId);
          }
        });
        tailer.watcher.on("error", () => {
          // Fallback pollTimer remains active
        });
      } catch {
        // Fallback pollTimer remains active
      }
    }

    this.tailers.set(runId, tailer);
    return tailer;
  }

  private disposeTailer(runId: string, tailer: ActiveRunTailer): void {
    clearInterval(tailer.pollTimer);
    tailer.watcher?.close();
    if (this.tailers.get(runId) === tailer) {
      this.tailers.delete(runId);
    }
  }

  notify(runId: string): void {
    this.flushRun(runId);
  }

  flushRun(runId: string): void {
    const tailer = this.tailers.get(runId);
    if (!tailer || tailer.subscribers.size === 0) return;

    if (!tailer.watcher && existsSync(dirname(tailer.eventsFile))) {
      try {
        tailer.watcher = watch(dirname(tailer.eventsFile), (_eventType, filename) => {
          if (!filename || filename === "events.jsonl") {
            this.flushRun(runId);
          }
        });
        tailer.watcher.on("error", () => {});
      } catch {
        // Fallback pollTimer remains active
      }
    }

    let minOffset = Number.POSITIVE_INFINITY;
    for (const sub of tailer.subscribers.values()) {
      if (sub.offset < minOffset) minOffset = sub.offset;
    }
    if (!Number.isFinite(minOffset)) return;

    const read = readEventsIncremental(tailer.eventsFile, minOffset);
    for (const warning of read.warnings) {
      console.error("[SIMPLEFLOW][STREAM]", warning);
    }

    for (const [res, sub] of [...tailer.subscribers.entries()]) {
      if (res.writableEnded || res.destroyed) {
        sub.cleanup();
        continue;
      }
      if (read.nextOffset < sub.offset) {
        sub.offset = 0;
      }
      for (const item of read.events) {
        if (item.endOffset <= sub.offset) continue;
        if (!writeSseFrame(res, item)) {
          sub.cleanup();
          break;
        }
        sub.offset = item.endOffset;
      }
    }
  }

  subscribe(runId: string, runDir: string, req: IncomingMessage, res: ServerResponse): void {
    const eventsFile = join(runDir, "events.jsonl");
    const resumeOffset = parseLastEventId(req);

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });

    const initial = readEventsIncremental(eventsFile, resumeOffset);
    for (const warning of initial.warnings) {
      console.error("[SIMPLEFLOW][STREAM]", warning);
    }

    let currentOffset = resumeOffset;
    if (initial.nextOffset < resumeOffset) {
      currentOffset = 0;
    }
    for (const item of initial.events) {
      if (!writeSseFrame(res, item)) return;
      currentOffset = item.endOffset;
    }
    currentOffset = Math.max(currentOffset, initial.nextOffset);

    const tailer = this.getOrCreateTailer(runId, eventsFile);

    const keepalive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(": keepalive\n\n");
      } catch {
        cleanup();
      }
    }, 15_000);
    keepalive.unref();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(keepalive);
      req.off("close", cleanup);
      res.off("close", cleanup);
      res.off("error", cleanup);
      tailer.subscribers.delete(res);
      if (tailer.subscribers.size === 0) {
        this.disposeTailer(runId, tailer);
      }
    };

    tailer.subscribers.set(res, { offset: currentOffset, cleanup });
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  closeAll(): void {
    for (const [runId, tailer] of [...this.tailers.entries()]) {
      for (const [res, sub] of [...tailer.subscribers.entries()]) {
        sub.cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
      }
      this.disposeTailer(runId, tailer);
    }
    this.tailers.clear();
  }
}
