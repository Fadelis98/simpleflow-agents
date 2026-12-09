import { LineStreamNormalizer, type RunEvent } from "@simpleflow/core";
import { getBoolFlag, getStringFlag } from "./args.js";

export type ProgressMode = "text" | "jsonl" | "quiet";

export interface ProgressReporter {
  (event: RunEvent): void;
  stop(): void;
}

export function resolveProgressMode(flags: Record<string, string | boolean>): ProgressMode {
  if (getBoolFlag(flags, "quiet")) return "quiet";
  const raw = getStringFlag(flags, "progress");
  if (!raw) return "text";
  if (raw === "text" || raw === "jsonl" || raw === "quiet") return raw;
  throw new Error(`Invalid '--progress' value '${raw}'. Expected 'text', 'jsonl', or 'quiet'.`);
}

function formatClock(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toISOString().slice(11, 19);
}

function resolveHeartbeatMs(override?: number): number {
  if (override !== undefined) return Math.max(0, override);
  const envVal = process.env.SIMPLEFLOW_HEARTBEAT_MS;
  if (envVal !== undefined && envVal.trim() !== "") {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 30_000;
}

export function createStderrProgressReporter(opts?: {
  mode?: ProgressMode;
  quiet?: boolean;
  heartbeatMs?: number;
  runDirResolver?: (runId: string) => string;
  write?: (line: string) => void;
}): ProgressReporter {
  const mode: ProgressMode = opts?.quiet ? "quiet" : (opts?.mode ?? "text");
  if (mode === "quiet") {
    return Object.assign((_event: RunEvent) => {}, { stop: () => {} });
  }

  const emitLine = opts?.write ?? ((line: string) => {
    process.stderr.write(`${line}\n`);
  });
  const emitJson = (payload: Record<string, unknown>) => {
    emitLine(JSON.stringify(payload));
  };

  const normalizer = new LineStreamNormalizer();
  const seenItemIds = new Set<string>();
  const lastThinkingAt = new Map<string, number>();
  const runningSteps = new Map<
    string,
    { startedAtMs: number; lastActivityMs: number; lastAction?: string; provider?: string }
  >();
  let activeRunId: string | undefined;
  let doneCount = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const heartbeatMs = resolveHeartbeatMs(opts?.heartbeatMs);
  const ensureHeartbeat = () => {
    if (timer || heartbeatMs <= 0) return;
    timer = setInterval(() => {
      if (runningSteps.size === 0) return;
      const now = Date.now();
      const ts = new Date(now).toISOString();
      const runningSummary = [...runningSteps.entries()].map(([id, info]) => ({
        id,
        elapsedSec: Math.round((now - info.startedAtMs) / 1000),
        idleSec: Math.round((now - info.lastActivityMs) / 1000),
        ...(info.lastAction ? { lastAction: info.lastAction } : {}),
      }));
      if (mode === "jsonl") {
        emitJson({
          type: "run.heartbeat",
          ts,
          runId: activeRunId,
          done: doneCount,
          running: runningSummary,
        });
      } else {
        const parts = runningSummary.map(
          (s) => `${s.id}(${s.elapsedSec}s, idle=${s.idleSec}s${s.lastAction ? `, last="${s.lastAction}"` : ""})`
        );
        emitLine(`[${formatClock(ts)}] ⋯ [heartbeat] running=[${parts.join(", ")}] done=${doneCount}`);
      }
    }, heartbeatMs);
    timer.unref?.();
  };

  const handler = (event: RunEvent) => {
    const t = formatClock(event.ts);
    switch (event.type) {
      case "run.started": {
        activeRunId = event.runId;
        const runDir = opts?.runDirResolver ? opts.runDirResolver(event.runId) : undefined;
        const statusCmd = `simpleflow status ${event.runId} --json`;
        if (mode === "jsonl") {
          emitJson({
            type: "run.anchor",
            ts: event.ts,
            runId: event.runId,
            flowId: event.flowId,
            ...(runDir ? { runDir } : {}),
            statusCmd,
          });
        } else {
          emitLine(`[${t}] ▶ run ${event.runId} started (flow=${event.flowId}) | ${statusCmd}`);
        }
        ensureHeartbeat();
        break;
      }
      case "run.retried":
        activeRunId = event.runId;
        if (mode === "jsonl") {
          emitJson({
            type: "run.retried",
            ts: event.ts,
            runId: event.runId,
            mode: event.mode,
            stepIds: event.stepIds,
            reusedStepIds: event.reusedStepIds,
          });
        } else {
          emitLine(
            `[${t}] ↻ retry ${event.runId} mode=${event.mode} steps=[${event.stepIds.join(", ")}] reused=[${event.reusedStepIds.join(", ")}]`
          );
        }
        ensureHeartbeat();
        break;
      case "step.started": {
        const now = Date.now();
        normalizer.resetStep(event.stepId);
        runningSteps.set(event.stepId, {
          startedAtMs: now,
          lastActivityMs: now,
          provider: event.provider ?? event.stepType,
        });
        ensureHeartbeat();
        if (mode === "jsonl") {
          emitJson({
            type: "step.started",
            ts: event.ts,
            runId: event.runId,
            stepId: event.stepId,
            provider: event.provider ?? event.stepType,
            iteration: event.iteration ?? 1,
          });
        } else {
          emitLine(
            `[${t}] ▶ ${event.stepId} (${event.provider ?? event.stepType}${event.iteration && event.iteration > 1 ? ` iter#${event.iteration}` : ""})`
          );
        }
        break;
      }
      case "step.stream": {
        const stepTrack = runningSteps.get(event.stepId);
        if (stepTrack) stepTrack.lastActivityMs = Date.now();
        const entries = normalizer.push(event.stepId, event.stream, event.chunk, event.ts);
        for (const entry of entries) {
          if (entry.kind === "cmd") {
            const key = entry.id ? `${event.stepId}:${entry.id}:${entry.status ?? ""}` : "";
            if (key && seenItemIds.has(key)) continue;
            if (key) seenItemIds.add(key);
            if (entry.status === "completed" && entry.id && seenItemIds.has(`${event.stepId}:${entry.id}:started`)) {
              continue;
            }
            if (stepTrack) stepTrack.lastAction = `Cmd ${entry.label}`;
            if (mode === "jsonl") {
              emitJson({ type: "step.action", ts: event.ts, stepId: event.stepId, kind: "cmd", label: entry.label });
            } else {
              emitLine(`[${t}]   [${event.stepId}] [Cmd] ${entry.label}`);
            }
          } else if (entry.kind === "tool") {
            const key = entry.id ? `${event.stepId}:${entry.id}` : "";
            if (key && seenItemIds.has(key)) continue;
            if (key) seenItemIds.add(key);
            if (stepTrack) stepTrack.lastAction = `Tool ${entry.label}`;
            if (mode === "jsonl") {
              emitJson({ type: "step.action", ts: event.ts, stepId: event.stepId, kind: "tool", label: entry.label });
            } else {
              emitLine(`[${t}]   [${event.stepId}] [Tool] ${entry.label}`);
            }
          } else if (entry.kind === "thinking") {
            const now = Date.now();
            const prev = lastThinkingAt.get(event.stepId) ?? 0;
            if (now - prev >= 10_000) {
              lastThinkingAt.set(event.stepId, now);
              if (stepTrack) stepTrack.lastAction = `Thinking ${entry.label}`;
              if (mode === "jsonl") {
                emitJson({ type: "step.action", ts: event.ts, stepId: event.stepId, kind: "thinking", label: entry.label });
              } else {
                emitLine(`[${t}]   [${event.stepId}] [Thinking] ${entry.label}`);
              }
            }
          }
        }
        break;
      }
      case "step.completed": {
        normalizer.flush(event.stepId, event.ts);
        runningSteps.delete(event.stepId);
        doneCount += 1;
        if (mode === "jsonl") {
          emitJson({
            type: "step.completed",
            ts: event.ts,
            stepId: event.stepId,
            durationMs: event.durationMs,
            ...(event.ok !== undefined ? { ok: event.ok } : {}),
            ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
          });
        } else {
          const dur = event.durationMs !== undefined ? ` (${(event.durationMs / 1000).toFixed(1)}s)` : "";
          if (event.ok === false) {
            emitLine(`[${t}] ✗ ${event.stepId}${dur} FAIL (exit ${event.exitCode ?? 1})`);
          } else if (event.ok === true) {
            emitLine(`[${t}] ✓ ${event.stepId}${dur} PASS (exit ${event.exitCode ?? 0})`);
          } else {
            emitLine(`[${t}] ✓ ${event.stepId}${dur}`);
          }
        }
        break;
      }
      case "step.failed": {
        normalizer.flush(event.stepId, event.ts);
        runningSteps.delete(event.stepId);
        if (mode === "jsonl") {
          emitJson({
            type: "step.failed",
            ts: event.ts,
            stepId: event.stepId,
            durationMs: event.durationMs,
            error: event.error,
          });
        } else {
          const dur = event.durationMs !== undefined ? ` (${(event.durationMs / 1000).toFixed(1)}s)` : "";
          emitLine(`[${t}] ✗ ${event.stepId}${dur}: ${event.error}`);
        }
        break;
      }
      case "gate.waiting":
        runningSteps.clear();
        stop();
        if (mode === "jsonl") {
          emitJson({
            type: "gate.waiting",
            ts: event.ts,
            runId: event.runId,
            stepId: event.stepId,
            allowedActions: event.pendingGate.allowedActions,
          });
        } else {
          emitLine(`[${t}] ⚑ gate ${event.stepId} waiting (actions=[${event.pendingGate.allowedActions.join(", ")}])`);
        }
        break;
      case "gate.resolved":
        if (mode === "jsonl") {
          emitJson({ type: "gate.resolved", ts: event.ts, runId: event.runId, stepId: event.stepId, action: event.decision.action });
        } else {
          emitLine(`[${t}] ✓ gate ${event.stepId} resolved (action=${event.decision.action})`);
        }
        break;
      case "run.completed":
        runningSteps.clear();
        stop();
        if (mode === "jsonl") {
          emitJson({ type: "run.completed", ts: event.ts, runId: event.runId, status: event.status });
        } else {
          emitLine(`[${t}] ✓ run ${event.runId} COMPLETED`);
        }
        break;
      case "run.failed":
        runningSteps.clear();
        stop();
        if (mode === "jsonl") {
          emitJson({ type: "run.failed", ts: event.ts, runId: event.runId, error: event.error });
        } else {
          emitLine(`[${t}] ✗ run ${event.runId} FAILED: ${event.error}`);
        }
        break;
      case "run.aborted":
        runningSteps.clear();
        stop();
        if (mode === "jsonl") {
          emitJson({ type: "run.aborted", ts: event.ts, runId: event.runId, stepId: event.stepId });
        } else {
          emitLine(`[${t}] ⊘ run ${event.runId} ABORTED at ${event.stepId}`);
        }
        break;
      default:
        break;
    }
  };

  return Object.assign(handler, { stop });
}
