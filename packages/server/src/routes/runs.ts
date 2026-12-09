import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import {
  applyRunFlowMetadata,
  buildLiveRunStatus,
  formatFlowScript,
  GateDecisionSchema,
  LegacyFlowSnapshotError,
  listAggregatedRunsDetailed,
  loadFlowByRef,
  locateRun,
  parseRunFlowSnapshot,
  resolveGraphForkTarget,
  RunNotFoundError,
  RunStateCorruptError,
  RunStore,
  SimpleFlowRunner,
  StepOverrideSchema,
  type Flow,
  type MockStepBehavior,
  type StepOverride,
} from "@simpleflow/core";
import type { RunEventBus } from "../event-bus.js";
import { HttpError, readJsonBody, sendJson } from "../http-utils.js";
import { readEventsIncremental, type RunStreamManager } from "../run-stream.js";
import { resolveTargetCwdForLaunch } from "./workspaces.js";

interface StartRunBody {
  flowRef?: string;
  script?: string;
  workspaceId?: string;
  cwd?: string;
  input: Record<string, unknown>;
  extraLenses: string[];
  stepOverrides?: Record<string, StepOverride>;
  inject?: string;
  codingProvider?: string;
  decisionProvider?: string;
  mockScript?: Record<string, MockStepBehavior>;
}

function parseStepOverrides(raw: unknown): Record<string, StepOverride> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "stepOverrides must be an object mapping stepId to override.");
  }
  const out: Record<string, StepOverride> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = StepOverrideSchema.safeParse(val);
    if (!parsed.success) {
      throw new HttpError(
        400,
        `stepOverrides.${key}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
      );
    }
    out[key] = parsed.data;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseStartRunBody(raw: unknown): StartRunBody {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  const rec = raw as Record<string, unknown>;
  const flowRef = typeof rec.flowRef === "string" && rec.flowRef.trim() ? rec.flowRef.trim() : undefined;
  const script = typeof rec.script === "string" && rec.script.trim() ? rec.script : undefined;
  if (!flowRef && !script) {
    throw new HttpError(400, "Specify either non-empty 'flowRef' or 'script'.");
  }
  const input = rec.input ?? {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new HttpError(400, "input must be a JSON object.");
  }
  const extraLenses = Array.isArray(rec.extraLenses)
    ? rec.extraLenses.filter((x): x is string => typeof x === "string")
    : [];
  const stepOverrides = parseStepOverrides(rec.stepOverrides);
  return {
    flowRef,
    script,
    workspaceId: typeof rec.workspaceId === "string" && rec.workspaceId.trim() ? rec.workspaceId.trim() : undefined,
    cwd: typeof rec.cwd === "string" && rec.cwd.trim() ? rec.cwd.trim() : undefined,
    input: input as Record<string, unknown>,
    extraLenses,
    stepOverrides,
    inject: typeof rec.inject === "string" ? rec.inject : undefined,
    codingProvider: typeof rec.codingProvider === "string" ? rec.codingProvider : undefined,
    decisionProvider: typeof rec.decisionProvider === "string" ? rec.decisionProvider : undefined,
    mockScript:
      rec.mockScript && typeof rec.mockScript === "object" && !Array.isArray(rec.mockScript)
        ? (rec.mockScript as Record<string, MockStepBehavior>)
        : undefined,
  };
}

function parseForkBody(raw: unknown): { fromStepId: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "Body must include non-empty 'fromStepId'.");
  }
  const fromStepId = (raw as Record<string, unknown>).fromStepId;
  if (typeof fromStepId !== "string" || fromStepId.trim().length === 0) {
    throw new HttpError(400, "Body must include non-empty 'fromStepId'.");
  }
  return { fromStepId };
}

function decodeRunId(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, "Invalid runId URL encoding.");
  }
}

function loadRunFlowSnapshot(
  store: RunStore,
  runId: string,
  state: ReturnType<RunStore["loadState"]>,
  presetsDir?: string
): { flow?: Flow; rawScript?: string } {
  const rawScript = store.loadFlowSnapshot(runId) ?? state.flowScript;
  if (rawScript) {
    // Fail fast if persisted snapshot is corrupted or uses removed pre-ADR-0009 syntax
    const flow = applyRunFlowMetadata({ ...parseRunFlowSnapshot(runId, rawScript), rawScript }, state);
    return { flow, rawScript };
  }
  const flow = applyRunFlowMetadata(
    loadFlowByRef(state.flowFilePath ?? state.flowId, { cwd: state.cwd, presetsDir }),
    state
  );
  return { flow, rawScript: flow.rawScript ?? formatFlowScript(flow) };
}

export interface RunsRouteContext {
  cwd: string;
  defaultCwd: string;
  workspaceId: string;
  explicitWorkspaceId?: string;
  runScope: "all" | "workspace";
  presetsDir?: string;
  bus: RunEventBus;
  streamManager: RunStreamManager;
  activeTasks: Map<string, Promise<unknown>>;
  inFlightGates: Set<string>;
}

function resolveRunForRequest(runId: string, ctx: RunsRouteContext, notFoundLabel = "Run") {
  let located;
  try {
    located = locateRun(runId, { cwd: ctx.cwd });
  } catch (err) {
    if (err instanceof RunNotFoundError) {
      throw new HttpError(404, `${notFoundLabel} '${runId}' not found.`);
    }
    if (err instanceof LegacyFlowSnapshotError) {
      throw new HttpError(422, err.message, err.code);
    }
    if (err instanceof RunStateCorruptError) {
      throw new HttpError(500, err.message, err.code);
    }
    throw err;
  }
  if (ctx.explicitWorkspaceId && located.workspaceId !== ctx.explicitWorkspaceId) {
    throw new HttpError(
      404,
      `${notFoundLabel} '${runId}' not found in workspace '${ctx.explicitWorkspaceId}'.`
    );
  }
  return located;
}

function loadStateForRequest(store: RunStore, runId: string, notFoundLabel = "Run") {
  try {
    return store.loadState(runId);
  } catch (err) {
    if (err instanceof RunNotFoundError) {
      throw new HttpError(404, `${notFoundLabel} '${runId}' not found.`);
    }
    if (err instanceof LegacyFlowSnapshotError) {
      throw new HttpError(422, err.message, err.code);
    }
    if (err instanceof RunStateCorruptError) {
      throw new HttpError(500, err.message, err.code);
    }
    throw err;
  }
}

export async function handleRunRoute(
  method: string,
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RunsRouteContext
): Promise<boolean> {
  if (method === "GET" && pathname === "/api/runs") {
    const listed = listAggregatedRunsDetailed({
      scope: ctx.runScope,
      cwd: ctx.cwd,
    });
    sendJson(res, 200, {
      ok: true,
      scope: ctx.runScope,
      workspaceId: ctx.workspaceId,
      runs: listed.runs,
      warnings: listed.warnings,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs") {
    const raw = await readJsonBody(req);
    const body = parseStartRunBody(raw);
    const resolvedTarget = resolveTargetCwdForLaunch(
      { workspaceId: body.workspaceId, cwd: body.cwd },
      ctx.cwd
    );
    const targetCwd = resolvedTarget.cwd;
    const targetStore = new RunStore(targetCwd);
    const runner = new SimpleFlowRunner(targetCwd, {
      presetsDir: ctx.presetsDir,
      runsDir: targetStore.runsDir,
    });

    try {
      runner.dryRun({
        flowRef: body.flowRef,
        script: body.script,
        cwd: targetCwd,
        input: body.input,
        extraLenses: body.extraLenses,
        stepOverrides: body.stepOverrides,
        inject: body.inject,
        codingProvider: body.codingProvider,
        decisionProvider: body.decisionProvider,
        presetsDir: ctx.presetsDir,
      });
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }

    const runId = `run-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;
    const task = runner
      .startRun({
        flowRef: body.flowRef,
        script: body.script,
        cwd: targetCwd,
        input: body.input,
        extraLenses: body.extraLenses,
        stepOverrides: body.stepOverrides,
        inject: body.inject,
        codingProvider: body.codingProvider,
        decisionProvider: body.decisionProvider,
        presetsDir: ctx.presetsDir,
        runId,
        mockScript: body.mockScript as Record<string, MockStepBehavior> | undefined,
        onEvent: (evt) => {
          ctx.bus.publish(evt);
          ctx.streamManager.notify(runId);
        },
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[SIMPLEFLOW][SERVER][ASYNC]", err);
        const failEvent = { type: "run.failed" as const, ts: new Date().toISOString(), runId, error: message };
        try {
          targetStore.appendEvent(runId, failEvent);
        } catch {
          // Ignore if run dir was not created yet
        }
        ctx.bus.publish(failEvent);
        ctx.streamManager.notify(runId);
      })
      .finally(() => ctx.activeTasks.delete(runId));

    ctx.activeTasks.set(runId, task);
    sendJson(res, 202, {
      ok: true,
      runId,
      workspaceId: resolvedTarget.workspaceId,
      cwd: targetCwd,
      status: "RUNNING",
    });
    return true;
  }

  const statusMatch = pathname.match(/^\/api\/runs\/([^/]+)\/status$/);
  if (method === "GET" && statusMatch) {
    const runId = decodeRunId(statusMatch[1]!);
    const located = resolveRunForRequest(runId, ctx);
    let live;
    try {
      live = buildLiveRunStatus(located.store, runId);
    } catch {
      throw new HttpError(404, `Run '${runId}' not found.`);
    }
    sendJson(res, 200, {
      ok: true,
      workspaceId: located.workspaceId,
      status: live,
    });
    return true;
  }

  const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
  if (method === "GET" && streamMatch) {
    const runId = decodeRunId(streamMatch[1]!);
    let runDir: string;
    try {
      const located = locateRun(runId, { cwd: ctx.cwd });
      if (ctx.explicitWorkspaceId && located.workspaceId !== ctx.explicitWorkspaceId) {
        throw new HttpError(404, `Run '${runId}' not found in workspace '${ctx.explicitWorkspaceId}'.`);
      }
      runDir = located.store.runDir(runId);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (ctx.explicitWorkspaceId && !ctx.activeTasks.has(runId)) {
        throw new HttpError(404, `Run '${runId}' not found in workspace '${ctx.explicitWorkspaceId}'.`);
      }
      runDir = new RunStore(ctx.cwd).runDir(runId);
    }
    ctx.streamManager.subscribe(runId, runDir, req, res);
    return true;
  }

  const gateMatch = pathname.match(/^\/api\/runs\/([^/]+)\/gate$/);
  if (method === "POST" && gateMatch) {
    const runId = decodeRunId(gateMatch[1]!);
    if (ctx.activeTasks.has(runId) || ctx.inFlightGates.has(runId)) {
      throw new HttpError(409, `Run '${runId}' is already executing.`);
    }
    ctx.inFlightGates.add(runId);
    try {
      const raw = await readJsonBody(req);
      if (ctx.activeTasks.has(runId)) {
        throw new HttpError(409, `Run '${runId}' is already executing.`);
      }
      const rawRec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      const expectedIteration =
        typeof rawRec.expectedIteration === "number" ? rawRec.expectedIteration : undefined;
      const parsed = GateDecisionSchema.safeParse(raw);
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      }

      const located = resolveRunForRequest(runId, ctx);
      const state = loadStateForRequest(located.store, runId);
      if (state.status !== "WAITING_HUMAN" || !state.pendingGate) {
        throw new HttpError(409, `Run '${runId}' is '${state.status}', not WAITING_HUMAN.`);
      }
      if (expectedIteration !== undefined && state.pendingGate.iteration !== expectedIteration) {
        throw new HttpError(
          409,
          `Stale gate submission: expected iteration ${expectedIteration}, current pending iteration is ${state.pendingGate.iteration ?? 1}.`
        );
      }
      if (!state.pendingGate.allowedActions.includes(parsed.data.action)) {
        throw new HttpError(
          400,
          `Gate action '${parsed.data.action}' is not allowed. Allowed: [${state.pendingGate.allowedActions.join(", ")}].`
        );
      }
      if (parsed.data.saveNoteAsLens) {
        const promptText = (parsed.data.saveNoteAsLens.prompt ?? parsed.data.humanNote ?? "").trim();
        if (!promptText) {
          throw new HttpError(400, "saveNoteAsLens requires either saveNoteAsLens.prompt or non-empty humanNote.");
        }
      }
      loadRunFlowSnapshot(located.store, runId, state, ctx.presetsDir);

      const runner = new SimpleFlowRunner(state.cwd, {
        presetsDir: ctx.presetsDir,
        runsDir: located.runsDir,
      });
      const task = runner
        .resumeRun(runId, parsed.data, {
          presetsDir: ctx.presetsDir,
          onEvent: (evt) => {
            ctx.bus.publish(evt);
            ctx.streamManager.notify(runId);
          },
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[SIMPLEFLOW][SERVER][ASYNC]", err);
          const failEvent = { type: "run.failed" as const, ts: new Date().toISOString(), runId, error: message };
          try {
            located.store.appendEvent(runId, failEvent);
          } catch {
            // Ignore if run dir unavailable
          }
          ctx.bus.publish(failEvent);
          ctx.streamManager.notify(runId);
        })
        .finally(() => ctx.activeTasks.delete(runId));

      ctx.activeTasks.set(runId, task);
      sendJson(res, 202, { ok: true, runId, status: "RUNNING" });
      return true;
    } finally {
      ctx.inFlightGates.delete(runId);
    }
  }

  const forkMatch = pathname.match(/^\/api\/runs\/([^/]+)\/fork$/);
  if (method === "POST" && forkMatch) {
    const sourceRunId = decodeRunId(forkMatch[1]!);
    const raw = await readJsonBody(req);
    const parsedFork = parseForkBody(raw);

    const located = resolveRunForRequest(sourceRunId, ctx, "Source run");
    const sourceState = loadStateForRequest(located.store, sourceRunId, "Source run");

    try {
      const { flow } = loadRunFlowSnapshot(located.store, sourceRunId, sourceState, ctx.presetsDir);
      if (!flow) {
        throw new Error(`Unable to load flow definition for run '${sourceRunId}'.`);
      }
      resolveGraphForkTarget(flow, parsedFork.fromStepId, sourceState);
    } catch (err) {
      if (err instanceof LegacyFlowSnapshotError) {
        throw new HttpError(422, err.message, err.code);
      }
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }

    const newRunId = `run-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;
    const runner = new SimpleFlowRunner(sourceState.cwd, {
      presetsDir: ctx.presetsDir,
      runsDir: located.runsDir,
    });
    const task = runner
      .forkAndRun(sourceRunId, parsedFork.fromStepId, {
        newRunId,
        presetsDir: ctx.presetsDir,
        onEvent: (evt) => {
          ctx.bus.publish(evt);
          ctx.streamManager.notify(newRunId);
        },
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[SIMPLEFLOW][SERVER][ASYNC]", err);
        const failEvent = { type: "run.failed" as const, ts: new Date().toISOString(), runId: newRunId, error: message };
        try {
          located.store.appendEvent(newRunId, failEvent);
        } catch {
          // Ignore if run dir unavailable
        }
        ctx.bus.publish(failEvent);
        ctx.streamManager.notify(newRunId);
      })
      .finally(() => ctx.activeTasks.delete(newRunId));

    ctx.activeTasks.set(newRunId, task);
    sendJson(res, 202, {
      ok: true,
      runId: newRunId,
      forkedFrom: { runId: sourceRunId, stepId: parsedFork.fromStepId },
      status: "RUNNING",
    });
    return true;
  }

  const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (method === "GET" && runMatch) {
    const runId = decodeRunId(runMatch[1]!);
    const located = resolveRunForRequest(runId, ctx);
    const state = loadStateForRequest(located.store, runId);
    const read = readEventsIncremental(join(located.store.runDir(runId), "events.jsonl"), 0);
    const events = read.events.map((item) => item.event);
    let flow: Flow | undefined;
    let rawScript: string | undefined;
    try {
      const snap = loadRunFlowSnapshot(located.store, runId, state, ctx.presetsDir);
      flow = snap.flow;
      rawScript = snap.rawScript;
    } catch (err) {
      if (err instanceof LegacyFlowSnapshotError) {
        throw new HttpError(422, err.message, err.code);
      }
      throw new HttpError(500, `Corrupted flow snapshot for run '${runId}': ${err instanceof Error ? err.message : String(err)}`);
    }
    sendJson(res, 200, {
      ok: true,
      workspaceId: located.workspaceId,
      state,
      events,
      nextEventOffset: read.nextOffset,
      flow,
      rawScript,
    });
    return true;
  }

  return false;
}
