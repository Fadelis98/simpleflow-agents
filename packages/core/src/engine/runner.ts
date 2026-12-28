import { randomUUID } from "node:crypto";
import {
  GateDecisionSchema,
  type Flow,
  type GateDecision,
  type RunEvent,
  type RunState,
  type SimpleFlowConfig,
  type StepOverride,
} from "../contracts/index.js";
import {
  detectInputKeyWarnings,
  formatFlowScript,
  parseFlowScript,
  parseRunFlowSnapshot,
  validateFlowGraph,
  type FlowValidationWarning,
} from "../dsl/index.js";
import { buildGateHistoryEntry, pauseRunAtGate } from "./context-injection.js";
import { ProviderRegistry, type MockStepBehavior } from "../providers/index.js";
import {
  appendRunIndexEntry,
  applyRunFlowMetadata,
  assertNoActiveWorkspaceWrite,
  loadConfig,
  loadFlowByRef,
  loadLensesForFlow,
  registerWorkspace,
  RunStore,
  saveUserLens,
  withWorkspaceWriteGuard,
} from "../store/index.js";
import {
  computeEntryNodes,
  evaluateOutgoingEdges,
  partitionRunnableBatch,
  resolveGraphForkTarget,
} from "./graph-scheduler.js";
import {
  advanceBatchEdges,
  executeRetryBatch,
  resolveRetryPlan,
  runBatchWithAbort,
  type RetryMode,
  type RetryPlan,
} from "./retry-helpers.js";
import {
  emitRunEvent,
  type RunnerContext,
} from "./step-executors.js";
import {
  buildExprContext,
  collectDryRunSteps,
  validateStepOverrides,
  type DryRunStepSummary,
} from "./step-helpers.js";

export interface StartRunOptions {
  flowRef?: string;
  flow?: Flow;
  script?: string;
  cwd: string;
  input?: Record<string, unknown>;
  extraLenses?: string[];
  stepOverrides?: Record<string, StepOverride>;
  inject?: string;
  codingProvider?: string;
  decisionProvider?: string;
  presetsDir?: string;
  runId?: string;
  mockScript?: Record<string, MockStepBehavior>;
  signal?: AbortSignal;
  onEvent?: (event: RunEvent) => void;
}

export interface DryRunPlan {
  ok: true;
  flowId: string;
  flowName: string;
  cwd: string;
  codingProvider: string;
  decisionProvider: string;
  lenses: string[];
  steps: DryRunStepSummary[];
  warnings: FlowValidationWarning[];
}

export class SimpleFlowRunner {
  private readonly store: RunStore;

  constructor(
    private readonly cwd: string,
    private readonly opts?: {
      presetsDir?: string;
      runsDir?: string;
      registry?: ProviderRegistry;
      config?: SimpleFlowConfig;
    }
  ) {
    this.store = new RunStore(cwd, opts?.runsDir);
  }

  getRunStore(): RunStore {
    return this.store;
  }

  private resolveFlowInput(opts: {
    flowRef?: string;
    flow?: Flow;
    script?: string;
    presetsDir?: string;
  }): { flow: Flow; rawScript: string } {
    if (opts.flow) {
      const rawScript = opts.flow.rawScript ?? formatFlowScript(opts.flow);
      return { flow: { ...opts.flow, rawScript }, rawScript };
    }
    if (opts.script !== undefined) {
      const flow = { ...parseFlowScript(opts.script), source: "inline" as const };
      return { flow, rawScript: opts.script };
    }
    if (opts.flowRef) {
      const flow = loadFlowByRef(opts.flowRef, {
        cwd: this.cwd,
        presetsDir: opts.presetsDir ?? this.opts?.presetsDir,
      });
      const rawScript = flow.rawScript ?? formatFlowScript(flow);
      return { flow: { ...flow, rawScript }, rawScript };
    }
    throw new Error("Specify 'flowRef', 'flow', or 'script' to start a run.");
  }

  private createContext(
    flow: Flow,
    overrides?: Partial<StartRunOptions> & { timeoutMs?: number; idleTimeoutMs?: number }
  ): RunnerContext {
    const config = this.opts?.config ?? loadConfig(this.cwd);
    const registry = this.opts?.registry ?? new ProviderRegistry(config);
    const lenses = loadLensesForFlow(flow, {
      cwd: this.cwd,
      presetsDir: overrides?.presetsDir ?? this.opts?.presetsDir,
    });
    const lensMap = new Map(lenses.map((l) => [l.id, l]));
    for (const inline of flow.inlineLenses ?? []) {
      lensMap.set(inline.id, { ...inline, source: "inline" });
    }
    return {
      cwd: this.cwd,
      flow,
      config,
      registry,
      store: this.store,
      lensMap,
      mockScript: overrides?.mockScript,
      timeoutOverrideMs: overrides?.timeoutMs,
      idleTimeoutOverrideMs: overrides?.idleTimeoutMs,
      signal: overrides?.signal,
      onEvent: overrides?.onEvent,
    };
  }

  dryRun(opts: Omit<StartRunOptions, "signal" | "onEvent" | "runId">): DryRunPlan {
    const { flow } = this.resolveFlowInput(opts);
    const lenses = loadLensesForFlow(flow, {
      cwd: this.cwd,
      presetsDir: opts.presetsDir ?? this.opts?.presetsDir,
    });
    const validation = validateFlowGraph(flow, lenses);
    if (!validation.ok) {
      throw new Error(`Flow validation failed:\n- ${validation.errors.join("\n- ")}`);
    }
    const config = this.opts?.config ?? loadConfig(this.cwd);
    const codingProvider = opts.codingProvider ?? flow.default_coding_provider ?? config.defaultCodingProvider;
    const decisionProvider =
      opts.decisionProvider ?? flow.default_decision_provider ?? config.defaultDecisionProvider;
    const registry = this.opts?.registry ?? new ProviderRegistry(config);
    registry.get(codingProvider);
    registry.get(decisionProvider);

    const extraLenses = opts.extraLenses ?? [];
    const lensIds = new Set([
      ...lenses.map((l) => l.id),
      ...(flow.inlineLenses ?? []).map((l) => l.id),
    ]);
    for (const id of extraLenses) {
      if (!lensIds.has(id)) {
        throw new Error(`Referenced lens '${id}' not found in presets, .simpleflow/lenses, or inline lenses.`);
      }
    }
    validateStepOverrides(opts.stepOverrides, lensIds, (id) => registry.get(id));

    const flatSteps = collectDryRunSteps(
      flow,
      (id) => registry.get(id),
      { codingProvider, decisionProvider, stepOverrides: opts.stepOverrides }
    );

    return {
      ok: true,
      flowId: flow.id,
      flowName: flow.name,
      cwd: this.cwd,
      codingProvider,
      decisionProvider,
      lenses: [...new Set([...flow.lenses, ...extraLenses])],
      steps: flatSteps,
      warnings: [...validation.warnings, ...detectInputKeyWarnings(flow, opts.input, opts.inject)],
    };
  }

  private indexRunState(state: RunState): void {
    try {
      registerWorkspace(this.cwd);
      const isTerminal =
        state.status === "COMPLETED" || state.status === "FAILED" || state.status === "ABORTED";
      appendRunIndexEntry({
        runId: state.runId,
        cwd: state.cwd,
        runsDir: this.store.runsDir,
        flowId: state.flowId,
        flowName: state.flowName,
        status: state.status,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        startedAt: state.createdAt,
        ...(isTerminal ? { finishedAt: state.updatedAt } : {}),
        ...(state.error ? { error: state.error } : {}),
      });
    } catch {
      // Index update is best-effort discovery metadata; primary state.json is already written
    }
  }

  async startRun(opts: StartRunOptions): Promise<RunState> {
    const { flow, rawScript } = this.resolveFlowInput(opts);
    const ctx = this.createContext(flow, opts);
    const validation = validateFlowGraph(flow, [...ctx.lensMap.values()]);
    if (!validation.ok) {
      throw new Error(`Flow validation failed:\n- ${validation.errors.join("\n- ")}`);
    }
    collectDryRunSteps(flow, (id) => ctx.registry.get(id), {
      codingProvider: opts.codingProvider ?? flow.default_coding_provider ?? ctx.config.defaultCodingProvider,
      decisionProvider: opts.decisionProvider ?? flow.default_decision_provider ?? ctx.config.defaultDecisionProvider,
      stepOverrides: opts.stepOverrides,
    });
    assertNoActiveWorkspaceWrite(this.store, this.cwd);

    const now = new Date().toISOString();
    const runId = opts.runId ?? `run-${now.slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;
    const state: RunState = {
      runId,
      flowId: flow.id,
      flowName: flow.name,
      flowFilePath: flow.filePath,
      ...(flow.pack !== undefined ? { flowPack: flow.pack } : {}),
      ...(flow.resourcesDir !== undefined ? { flowResourcesDir: flow.resourcesDir } : {}),
      flowScript: rawScript,
      cwd: this.cwd,
      status: "RUNNING",
      input: opts.input ?? {},
      extraLenses: opts.extraLenses ?? [],
      stepOverrides: opts.stepOverrides,
      inject: opts.inject,
      codingProviderOverride: opts.codingProvider,
      decisionProviderOverride: opts.decisionProvider,
      cursor: {
        readyQueue: computeEntryNodes(flow),
        edgeFireCounts: {},
        nodeVisitCounts: {},
        totalStepsExecuted: 0,
        executionOrder: [],
        pendingGateInjections: {},
      },
      steps: {},
      createdAt: now,
      updatedAt: now,
    };

    this.store.createRunDir(runId);
    this.store.writeFlowSnapshot(runId, rawScript);
    this.store.writeState(state);
    this.indexRunState(state);
    emitRunEvent(ctx, runId, { type: "run.started", ts: now, runId, flowId: flow.id, cwd: this.cwd });

    return this.driveExecution(state, ctx);
  }

  private loadRunFlow(state: RunState, presetsDir?: string): Flow {
    const snapshot = this.store.loadFlowSnapshot(state.runId) ?? state.flowScript;
    const flow = snapshot
      ? parseRunFlowSnapshot(state.runId, snapshot)
      : loadFlowByRef(state.flowFilePath ?? state.flowId, {
          cwd: this.cwd,
          presetsDir: presetsDir ?? this.opts?.presetsDir,
        });
    return applyRunFlowMetadata(flow, state);
  }

  async resumeRun(
    runId: string,
    rawDecision: GateDecision,
    opts?: {
      presetsDir?: string;
      mockScript?: Record<string, MockStepBehavior>;
      signal?: AbortSignal;
      onEvent?: (e: RunEvent) => void;
    }
  ): Promise<RunState> {
    const state = this.store.loadState(runId);
    if (state.status !== "WAITING_HUMAN" || !state.pendingGate) {
      throw new Error(`Run '${runId}' is in status '${state.status}' and cannot be resumed at a gate.`);
    }

    const decision = GateDecisionSchema.parse(rawDecision);
    const pending = state.pendingGate;
    if (!pending.allowedActions.includes(decision.action)) {
      throw new Error(
        `Gate action '${decision.action}' is not allowed for step '${pending.stepId}'. Allowed: [${pending.allowedActions.join(", ")}].`
      );
    }

    const flow = this.loadRunFlow(state, opts?.presetsDir);
    const ctx = this.createContext(flow, { ...opts, onEvent: opts?.onEvent });
    const now = new Date().toISOString();

    if (decision.saveNoteAsLens) {
      const lensPrompt = (decision.saveNoteAsLens.prompt ?? decision.humanNote ?? "").trim();
      if (!lensPrompt) {
        throw new Error("saveNoteAsLens requires either saveNoteAsLens.prompt or humanNote.");
      }
      const saved = saveUserLens(this.cwd, {
        id: decision.saveNoteAsLens.id,
        name: decision.saveNoteAsLens.name,
        tags: decision.saveNoteAsLens.tags,
        description: decision.saveNoteAsLens.description ?? `Saved from gate ${pending.stepId} in ${runId}`,
        prompt: lensPrompt,
      });
      ctx.lensMap.set(saved.id, saved);
      emitRunEvent(ctx, runId, {
        type: "lens.saved",
        ts: now,
        runId,
        lensId: saved.id,
        filePath: saved.filePath ?? "",
      });
    }

    const historyEntry = buildGateHistoryEntry(pending, decision, now);
    state.gateHistory = [...(state.gateHistory ?? []), historyEntry];

    const prevGate = state.steps[pending.stepId];
    state.steps[pending.stepId] = {
      id: pending.stepId,
      type: "gate",
      status: "COMPLETED",
      iteration: pending.iteration,
      action: decision.action,
      decision,
      data: decision,
      startedAt: prevGate?.startedAt ?? pending.requestedAt,
      completedAt: now,
      durationMs: Math.max(0, Date.parse(now) - Date.parse(pending.requestedAt)),
    };
    state.pendingGate = undefined;
    state.updatedAt = now;

    emitRunEvent(ctx, runId, {
      type: "gate.resolved",
      ts: now,
      runId,
      stepId: pending.stepId,
      iteration: pending.iteration,
      decision,
    });

    if (decision.action === "abort") {
      state.status = "ABORTED";
      this.store.writeState(state);
      this.indexRunState(state);
      emitRunEvent(ctx, runId, { type: "run.aborted", ts: now, runId, stepId: pending.stepId });
      return state;
    }

    const exprCtx = buildExprContext(state, flow);
    const { firedEdges, nextNodeIds } = evaluateOutgoingEdges(flow, pending.stepId, exprCtx, state.cursor);
    for (const edge of firedEdges) {
      emitRunEvent(ctx, runId, { type: "edge.fired", ts: now, runId, edgeId: edge.id, from: edge.from, to: edge.to });
    }
    const pendingInjections = { ...(state.cursor.pendingGateInjections ?? {}) };
    for (const nextId of nextNodeIds) pendingInjections[nextId] = pending.stepId;
    state.cursor.pendingGateInjections = pendingInjections;
    state.cursor.readyQueue = [...state.cursor.readyQueue, ...nextNodeIds];
    state.status = "RUNNING";
    this.store.writeState(state);
    return this.driveExecution(state, ctx);
  }

  async forkAndRun(
    sourceRunId: string,
    fromStepId: string,
    opts?: { newRunId?: string; presetsDir?: string; mockScript?: Record<string, MockStepBehavior>; signal?: AbortSignal; onEvent?: (e: RunEvent) => void }
  ): Promise<RunState> {
    const source = this.store.loadState(sourceRunId);
    const flow = this.loadRunFlow(source, opts?.presetsDir);
    const { cursor, keepStepIds } = resolveGraphForkTarget(flow, fromStepId, source);
    const newRunId = opts?.newRunId ?? `run-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;
    const forked = this.store.forkRun(sourceRunId, fromStepId, newRunId, cursor, keepStepIds);
    this.store.writeFlowSnapshot(newRunId, flow.rawScript ?? formatFlowScript(flow));
    const ctx = this.createContext(flow, opts);
    emitRunEvent(ctx, newRunId, { type: "run.started", ts: new Date().toISOString(), runId: newRunId, flowId: flow.id, cwd: this.cwd });
    return this.driveExecution(forked, ctx);
  }

  planRetry(
    runId: string,
    opts?: { mode?: RetryMode; stepIds?: string[]; presetsDir?: string }
  ): RetryPlan {
    const state = this.store.loadState(runId);
    const flow = this.loadRunFlow(state, opts?.presetsDir);
    const ctx = this.createContext(flow, { presetsDir: opts?.presetsDir });
    return resolveRetryPlan(flow, state, ctx, { mode: opts?.mode, stepIds: opts?.stepIds });
  }

  async retryRun(
    runId: string,
    opts?: { mode?: RetryMode; stepIds?: string[]; timeoutMs?: number; idleTimeoutMs?: number; presetsDir?: string; mockScript?: Record<string, MockStepBehavior>; signal?: AbortSignal; onEvent?: (e: RunEvent) => void }
  ): Promise<RunState> {
    const state = this.store.loadState(runId);
    const flow = this.loadRunFlow(state, opts?.presetsDir);
    const ctx = this.createContext(flow, opts);
    const plan = resolveRetryPlan(flow, state, ctx, { mode: opts?.mode, stepIds: opts?.stepIds });
    return withWorkspaceWriteGuard({
      store: this.store,
      cwd: this.cwd,
      flow,
      runId,
      stepOverrides: state.stepOverrides,
      fn: async () => ((await executeRetryBatch(plan, state, ctx)) ? this.driveExecutionLoop(state, ctx) : state),
    });
  }

  private async driveExecution(state: RunState, ctx: RunnerContext): Promise<RunState> {
    return withWorkspaceWriteGuard({
      store: this.store, cwd: this.cwd, flow: ctx.flow, runId: state.runId, stepOverrides: state.stepOverrides,
      fn: () => this.driveExecutionLoop(state, ctx),
    });
  }

  private async driveExecutionLoop(state: RunState, ctx: RunnerContext): Promise<RunState> {
    try {
      while (state.cursor.readyQueue.length > 0) {
        const { batch, deferred } = partitionRunnableBatch(ctx.flow, state.cursor.readyQueue);
        if (batch.length === 0) break;

        const maxSteps = ctx.flow.max_steps ?? 50;
        if (state.cursor.totalStepsExecuted + batch.length > maxSteps) {
          throw new Error(`Flow '${ctx.flow.id}' exceeded max_steps limit (${maxSteps}).`);
        }

        state.cursor.readyQueue = deferred;

        if (batch.length === 1 && batch[0]!.kind === "gate") {
          const gateNode = batch[0]!;
          const visitCount = (state.cursor.nodeVisitCounts[gateNode.id] ?? 0) + 1;
          state.cursor.nodeVisitCounts[gateNode.id] = visitCount;
          state.cursor.totalStepsExecuted += 1;
          state.cursor.executionOrder.push(gateNode.id);
          pauseRunAtGate(gateNode, state, ctx, this.store);
          this.indexRunState(state);
          return state;
        }

        for (const node of batch) {
          state.cursor.nodeVisitCounts[node.id] = (state.cursor.nodeVisitCounts[node.id] ?? 0) + 1;
          state.cursor.totalStepsExecuted += 1;
        }
        state.currentStep = batch.map((n) => n.id).join(",");
        state.updatedAt = new Date().toISOString();
        this.store.writeState(state);

        await runBatchWithAbort(
          batch.map((node) => ({ node })),
          state,
          ctx
        );
        advanceBatchEdges(
          batch.map((n) => n.id),
          state,
          ctx
        );
      }

      const now = new Date().toISOString();
      state.status = "COMPLETED";
      state.currentStep = undefined;
      state.updatedAt = now;
      this.store.writeState(state);
      this.indexRunState(state);
      emitRunEvent(ctx, state.runId, { type: "run.completed", ts: now, runId: state.runId, status: "COMPLETED" });
      return state;
    } catch (err) {
      const now = new Date().toISOString();
      const message = err instanceof Error ? err.message : String(err);
      state.status = "FAILED";
      state.error = message;
      state.updatedAt = now;
      this.store.writeState(state);
      this.indexRunState(state);
      emitRunEvent(ctx, state.runId, { type: "run.failed", ts: now, runId: state.runId, error: message });
      return state;
    }
  }
}
