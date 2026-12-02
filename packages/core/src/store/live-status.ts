import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  normalizeRunEventsForStep,
  RunEventSchema,
  type NormalizedStreamKind,
  type PendingGate,
  type RunEvent,
  type RunState,
  type StepRecord,
} from "../contracts/index.js";
import type { RunStore } from "./run-store.js";

export interface CompactStreamAction {
  kind: NormalizedStreamKind;
  label: string;
  ts?: string;
  status?: "started" | "completed";
}

export interface CompactPendingGate {
  stepId: string;
  iteration?: number;
  requestedAt: string;
  allowedActions: string[];
  verdict?: string;
  summary?: string;
  actionableCount?: number;
  tradeoffCount?: number;
  scopeRiskCount?: number;
  upstreamStepIds?: string[];
  routes?: PendingGate["routes"];
}

export interface LiveRunningStep {
  id: string;
  type: StepRecord["type"];
  provider?: string;
  iteration?: number;
  startedAt: string;
  elapsedMs: number;
  lastActivityAt: string;
  idleMs: number;
  lastAction?: CompactStreamAction;
  recentActions: CompactStreamAction[];
}

export interface LiveCompletedStep {
  id: string;
  type: StepRecord["type"];
  provider?: string;
  status: "COMPLETED" | "SKIPPED";
  durationMs?: number;
  outputChars: number;
  artifactPath?: string;
}

export interface LiveFailedStep {
  id: string;
  type: StepRecord["type"];
  provider?: string;
  durationMs?: number;
  error?: string;
  artifactPath?: string;
}

export interface CompactSynthesisSummary {
  stepId: string;
  iteration?: number;
  verdict: string;
  summary: string;
  actionableCount: number;
  tradeoffCount: number;
  scopeRiskCount: number;
}

export interface LiveRunStatus {
  runId: string;
  flowId: string;
  flowName: string;
  cwd: string;
  runDir: string;
  status: RunState["status"];
  elapsedMs: number;
  createdAt: string;
  updatedAt: string;
  counts: {
    running: number;
    completed: number;
    failed: number;
    skipped: number;
    total: number;
  };
  runningSteps: LiveRunningStep[];
  completedSteps: LiveCompletedStep[];
  failedSteps: LiveFailedStep[];
  latestSynthesis?: CompactSynthesisSummary;
  pendingGate?: CompactPendingGate;
  error?: string;
  nextActionHint: "wait" | "resume_gate" | "retry_failed" | "done";
  suggestedCommand?: string;
}

export function extractSynthesisSummary(rec: StepRecord): CompactSynthesisSummary | undefined {
  if (rec.type !== "synthesize" || rec.status !== "COMPLETED" || !rec.data || typeof rec.data !== "object") {
    return undefined;
  }
  const d = rec.data as Record<string, unknown>;
  if (typeof d.verdict !== "string" || typeof d.summary !== "string") return undefined;
  return {
    stepId: rec.id,
    iteration: rec.iteration,
    verdict: d.verdict,
    summary: d.summary.length > 300 ? `${d.summary.slice(0, 300)}…` : d.summary,
    actionableCount: Array.isArray(d.actionable) ? d.actionable.length : 0,
    tradeoffCount: Array.isArray(d.tradeoffs) ? d.tradeoffs.length : 0,
    scopeRiskCount: Array.isArray(d.scopeRisks) ? d.scopeRisks.length : 0,
  };
}

export interface StepStreamTailResult {
  stepId: string;
  attempt: number;
  attempts: number[];
  totalEntries: number;
  truncated: boolean;
  entries: CompactStreamAction[];
}

function parseIsoMs(ts: string | undefined, fallbackMs: number): number {
  if (!ts) return fallbackMs;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

function resolveStepArtifactPath(store: RunStore, runId: string, rec: StepRecord): string | undefined {
  const candidate = store.stepOutputPath(runId, `${rec.id}-iter${rec.iteration ?? 1}`);
  return existsSync(candidate) ? candidate : undefined;
}

export function loadEventsTolerant(store: RunStore, runId: string): RunEvent[] {
  const file = join(store.runDir(runId), "events.jsonl");
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, "utf8");
  const lines = raw.split("\n");
  const completeCount = raw.endsWith("\n") ? lines.length - 1 : Math.max(0, lines.length - 1);
  const events: RunEvent[] = [];
  for (let i = 0; i < completeCount; i += 1) {
    const trimmed = lines[i]?.trim();
    if (!trimmed) continue;
    try {
      events.push(RunEventSchema.parse(JSON.parse(trimmed) as unknown));
    } catch {
      // Ignore malformed line while an external writer is active
    }
  }
  return events;
}

export function compactPendingGate(gate: PendingGate | undefined): CompactPendingGate | undefined {
  if (!gate) return undefined;
  return {
    stepId: gate.stepId,
    iteration: gate.iteration,
    requestedAt: gate.requestedAt,
    allowedActions: gate.allowedActions,
    verdict: gate.review?.verdict,
    summary: gate.review?.summary
      ? gate.review.summary.length > 240
        ? `${gate.review.summary.slice(0, 239)}…`
        : gate.review.summary
      : undefined,
    actionableCount: gate.review?.actionable.length,
    tradeoffCount: gate.review?.tradeoffs.length,
    scopeRiskCount: gate.review?.scopeRisks.length,
    upstreamStepIds: gate.upstream?.map((u) => u.stepId),
    routes: gate.routes,
  };
}

export function resolveTargetRunId(store: RunStore, explicitRunId?: string): string {
  if (explicitRunId && explicitRunId.trim()) {
    return explicitRunId.trim();
  }
  const runs = store.listRuns();
  if (runs.length === 0) {
    throw new Error(`No persisted runs found in '${store.runsDir}'.`);
  }
  const running = runs.find((r) => r.status === "RUNNING");
  if (running) return running.runId;
  const waiting = runs.find((r) => r.status === "WAITING_HUMAN");
  if (waiting) return waiting.runId;
  return runs[0]!.runId;
}

export function readNormalizedStepStreamTail(
  store: RunStore,
  runId: string,
  stepId: string,
  limit = 20,
  attempt?: number
): StepStreamTailResult {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const events = loadEventsTolerant(store, runId);
  const projection = normalizeRunEventsForStep(events, stepId, attempt);
  const allCompact: CompactStreamAction[] = projection.entries.map((entry) => ({
    kind: entry.kind,
    label: entry.label,
    ...(entry.ts ? { ts: entry.ts } : {}),
    ...(entry.status ? { status: entry.status } : {}),
  }));
  const sliceStart = Math.max(0, allCompact.length - safeLimit);
  return {
    stepId,
    attempt: projection.activeAttempt,
    attempts: projection.attempts,
    totalEntries: allCompact.length,
    truncated: sliceStart > 0,
    entries: allCompact.slice(sliceStart),
  };
}

export function buildLiveRunStatus(
  store: RunStore,
  runId: string,
  opts?: { recentLimit?: number; nowMs?: number }
): LiveRunStatus {
  const nowMs = opts?.nowMs ?? Date.now();
  const recentLimit = Math.max(1, Math.min(20, Math.floor(opts?.recentLimit ?? 5)));
  const state = store.loadState(runId);
  const events = loadEventsTolerant(store, runId);

  const lastActivityByStep = new Map<string, string>();
  for (const evt of events) {
    if (evt.type === "step.started" || evt.type === "step.stream") {
      lastActivityByStep.set(evt.stepId, evt.ts);
    }
  }

  const runningSteps: LiveRunningStep[] = [];
  const completedSteps: LiveCompletedStep[] = [];
  const failedSteps: LiveFailedStep[] = [];
  let skippedCount = 0;

  for (const rec of Object.values(state.steps)) {
    if (rec.status === "RUNNING") {
      const projection = normalizeRunEventsForStep(events, rec.id);
      const compactEntries: CompactStreamAction[] = projection.entries.map((entry) => ({
        kind: entry.kind,
        label: entry.label,
        ...(entry.ts ? { ts: entry.ts } : {}),
        ...(entry.status ? { status: entry.status } : {}),
      }));
      const recentActions = compactEntries.slice(-recentLimit);
      const lastActivityAt = lastActivityByStep.get(rec.id) ?? rec.startedAt;
      runningSteps.push({
        id: rec.id,
        type: rec.type,
        provider: rec.provider,
        iteration: rec.iteration,
        startedAt: rec.startedAt,
        elapsedMs: Math.max(0, nowMs - parseIsoMs(rec.startedAt, nowMs)),
        lastActivityAt,
        idleMs: Math.max(0, nowMs - parseIsoMs(lastActivityAt, nowMs)),
        lastAction: recentActions[recentActions.length - 1],
        recentActions,
      });
    } else if (rec.status === "FAILED") {
      failedSteps.push({
        id: rec.id,
        type: rec.type,
        provider: rec.provider,
        durationMs: rec.durationMs,
        error: rec.error,
        artifactPath: resolveStepArtifactPath(store, runId, rec),
      });
    } else if (rec.status === "SKIPPED") {
      skippedCount += 1;
      completedSteps.push({
        id: rec.id,
        type: rec.type,
        provider: rec.provider,
        status: "SKIPPED",
        durationMs: rec.durationMs,
        outputChars: rec.outputText?.length ?? 0,
      });
    } else if (rec.status === "COMPLETED") {
      completedSteps.push({
        id: rec.id,
        type: rec.type,
        provider: rec.provider,
        status: "COMPLETED",
        durationMs: rec.durationMs,
        outputChars: rec.outputText?.length ?? 0,
        artifactPath: resolveStepArtifactPath(store, runId, rec),
      });
    }
  }

  const isTerminal = state.status === "COMPLETED" || state.status === "FAILED" || state.status === "ABORTED";
  const endMs = isTerminal ? parseIsoMs(state.updatedAt, nowMs) : nowMs;
  const elapsedMs = Math.max(0, endMs - parseIsoMs(state.createdAt, endMs));

  let latestSynthesis: CompactSynthesisSummary | undefined;
  let latestSynthTs = -1;
  for (const rec of Object.values(state.steps)) {
    const synthSummary = extractSynthesisSummary(rec);
    if (!synthSummary) continue;
    const ts = parseIsoMs(rec.completedAt ?? rec.startedAt, 0);
    if (ts >= latestSynthTs) {
      latestSynthTs = ts;
      latestSynthesis = synthSummary;
    }
  }

  let nextActionHint: LiveRunStatus["nextActionHint"] = "done";
  let suggestedCommand: string | undefined;
  if (state.status === "RUNNING") {
    nextActionHint = "wait";
    suggestedCommand = `simpleflow status ${runId} --json`;
  } else if (state.status === "WAITING_HUMAN") {
    nextActionHint = "resume_gate";
    const firstAction = state.pendingGate?.allowedActions[0] ?? "approve";
    suggestedCommand = `simpleflow resume ${runId} --decision-json '{"action":"${firstAction}"}' --json`;
  } else if (state.status === "FAILED") {
    nextActionHint = "retry_failed";
    suggestedCommand = `simpleflow retry ${runId} --dry-run --json`;
  }

  return {
    runId: state.runId,
    flowId: state.flowId,
    flowName: state.flowName,
    cwd: state.cwd,
    runDir: store.runDir(runId),
    status: state.status,
    elapsedMs,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    counts: {
      running: runningSteps.length,
      completed: completedSteps.length - skippedCount,
      failed: failedSteps.length,
      skipped: skippedCount,
      total: Object.keys(state.steps).length,
    },
    runningSteps,
    completedSteps,
    failedSteps,
    ...(latestSynthesis ? { latestSynthesis } : {}),
    pendingGate: compactPendingGate(state.pendingGate),
    error: state.error,
    nextActionHint,
    suggestedCommand,
  };
}
