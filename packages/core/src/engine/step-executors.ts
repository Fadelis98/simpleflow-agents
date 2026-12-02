import {
  isControlEdge,
  resolveEffectiveAccess,
  type Flow,
  type FlowNode,
  type Lens,
  type RunEvent,
  type RunState,
  type SimpleFlowConfig,
  type StepRecord,
} from "../contracts/index.js";
import {
  captureGitWorkspaceState,
  ProviderRegistry,
  type MockStepBehavior,
} from "../providers/index.js";
import type { RunStore } from "../store/index.js";
import { assemblePrompt } from "../template.js";
import { buildContextInputsForNode } from "./context-injection.js";
import { extractStructuredOutput } from "./output-extractor.js";
import { buildParallelWriteConstraints } from "./parallel-write.js";
import {
  buildExprContext,
  formatSelectedFindings,
  markGateContextDelivered,
  peekGateContextForNode,
  resolveLenses,
  resolveSessionSource,
} from "./step-helpers.js";

export interface RunnerContext {
  cwd: string;
  flow: Flow;
  config: SimpleFlowConfig;
  registry: ProviderRegistry;
  store: RunStore;
  lensMap: Map<string, Lens>;
  mockScript?: Record<string, MockStepBehavior>;
  timeoutOverrideMs?: number;
  idleTimeoutOverrideMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: RunEvent) => void;
}

export function emitRunEvent(ctx: RunnerContext, runId: string, event: RunEvent): void {
  ctx.store.appendEvent(runId, event);
  ctx.onEvent?.(event);
}

export function resolveCodingProvider(explicit: string | undefined, ctx: RunnerContext, state: RunState): string {
  return explicit ?? state.codingProviderOverride ?? ctx.flow.default_coding_provider ?? ctx.config.defaultCodingProvider;
}

export function resolveDecisionProvider(explicit: string | undefined, ctx: RunnerContext, state: RunState): string {
  return explicit ?? state.decisionProviderOverride ?? ctx.flow.default_decision_provider ?? ctx.config.defaultDecisionProvider;
}

export interface RetryStepOverride {
  mode: "resume" | "fresh";
  sessionId?: string;
}

const DEFAULT_RESUME_CONTINUATION_PROMPT =
  "Your previous execution for this step was interrupted before completion. Resume from where you left off in this session and complete the final output requested in your original instructions.";

export async function executeAgentOrProbe(
  node: FlowNode,
  state: RunState,
  ctx: RunnerContext,
  retryOverride?: RetryStepOverride,
  batchNodes?: FlowNode[]
): Promise<void> {
  const iter = state.cursor.nodeVisitCounts[node.id] ?? 1;
  const override = state.stepOverrides?.[node.id];
  const providerId = resolveCodingProvider(override?.provider ?? node.provider, ctx, state);
  const driver = ctx.registry.get(providerId);
  const exprCtx = buildExprContext(state);
  let sessionMode = node.session_mode ?? (node.kind === "probe" ? "resume" : "fresh");
  const effectiveAccess = resolveEffectiveAccess(node, override) ?? (node.kind === "probe" ? "readonly" : "write");
  const readonly = effectiveAccess !== "write";
  const allowNoop = node.kind === "probe" ? (node.allow_noop ?? true) : false;
  driver.validateAccess?.(effectiveAccess);

  const resolvedSource = resolveSessionSource(node.session_from, state.steps);
  let sessionId = resolvedSource.sessionId;
  let resumeSummary = resolvedSource.resumeSummary;

  if (!sessionId && sessionMode === "resume" && iter > 1) {
    const priorSelf = state.steps[node.id];
    if (priorSelf?.sessionId) {
      sessionId = priorSelf.sessionId;
      resumeSummary = priorSelf.outputText;
    }
  }

  let useContinuationPrompt = false;
  if (retryOverride) {
    if (retryOverride.mode === "resume" && retryOverride.sessionId && driver.capabilities.supportsResume) {
      sessionMode = "resume";
      sessionId = retryOverride.sessionId;
      useContinuationPrompt = true;
    } else {
      sessionMode = "fresh";
      sessionId = undefined;
    }
  }

  const gateCtx = useContinuationPrompt ? {} : peekGateContextForNode(node.id, state, ctx.flow);
  const lenses = resolveLenses(
    ctx.lensMap,
    ctx.flow.lenses,
    override?.lenses ?? node.lenses ?? [],
    state.extraLenses,
    gateCtx.decision?.extraLenses ?? []
  );
  const contextInputsText = useContinuationPrompt
    ? undefined
    : buildContextInputsForNode({
        flow: ctx.flow,
        node,
        state,
        skipLatestGateOccurrence:
          gateCtx.gateId && gateCtx.iteration
            ? { gateId: gateCtx.gateId, iteration: gateCtx.iteration }
            : undefined,
      });

  const extraConstraints = buildParallelWriteConstraints({ flow: ctx.flow, node, batchNodes, stepOverrides: state.stepOverrides });
  const prompt = useContinuationPrompt
    ? assemblePrompt({
        basePrompt: DEFAULT_RESUME_CONTINUATION_PROMPT,
        ctx: exprCtx,
        lenses: [],
        access: effectiveAccess,
        readonly,
        allowNoop,
        inject: [state.inject, node.inject, override?.inject].filter(Boolean).join("\n\n") || undefined,
        outputSchema: node.output_schema,
        extraConstraints,
      })
    : assemblePrompt({
        basePrompt: node.prompt ?? "",
        ctx: exprCtx,
        lenses,
        access: effectiveAccess,
        readonly,
        allowNoop,
        inject: [state.inject, node.inject, override?.inject].filter(Boolean).join("\n\n") || undefined,
        contextInputsText,
        humanNote: gateCtx.decision?.humanNote,
        selectedFindingsText: formatSelectedFindings(gateCtx.review, gateCtx.decision),
        outputSchema: node.output_schema,
        extraConstraints,
      });

  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  let capturedSessionId: string | undefined = sessionId;

  emitRunEvent(ctx, state.runId, {
    type: "step.started",
    ts: startedAt,
    runId: state.runId,
    stepId: node.id,
    stepType: node.kind,
    provider: providerId,
    iteration: iter,
  });

  const gitBefore = readonly ? await captureGitWorkspaceState(ctx.cwd) : null;

  let result;
  try {
    result = await driver.invoke({
      providerId,
      cwd: ctx.cwd,
      stepId: node.id,
      stepType: node.kind,
      iteration: iter,
      prompt,
      sessionMode,
      sessionId,
      resumeSummary,
      access: effectiveAccess,
      readonly,
      allowNoop: node.kind === "probe" ? allowNoop : undefined,
      model: node.model,
      outputSchema: node.output_schema,
      timeoutMs: ctx.timeoutOverrideMs ?? node.timeout_ms,
      idleTimeoutMs: ctx.idleTimeoutOverrideMs,
      signal: ctx.signal,
      mockScript: ctx.mockScript,
      onSessionId: (sid) => {
        capturedSessionId = sid;
      },
      onStream: (chunk) => {
        emitRunEvent(ctx, state.runId, {
          type: "step.stream",
          ts: new Date().toISOString(),
          runId: state.runId,
          stepId: node.id,
          stream: chunk.stream,
          chunk: chunk.chunk,
        });
      },
    });

    if (readonly && gitBefore?.status === "ok") {
      const gitAfter = await captureGitWorkspaceState(ctx.cwd);
      if (gitAfter.status === "ok" && gitAfter.snapshot !== gitBefore.snapshot) {
        throw new Error(`Readonly guard violated on node '${node.id}': workspace dirty state changed.`);
      }
      if (gitAfter.status === "error") {
        throw new Error(`Readonly guard failed to inspect git state on node '${node.id}': ${gitAfter.message}`);
      }
    }
  } catch (err) {
    const failedAt = new Date().toISOString();
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - startedMs;
    state.steps[node.id] = {
      id: node.id,
      type: node.kind,
      status: "FAILED",
      iteration: iter,
      provider: providerId,
      sessionId: capturedSessionId,
      sessionMode,
      error: message,
      startedAt,
      completedAt: failedAt,
      durationMs,
    };
    emitRunEvent(ctx, state.runId, {
      type: "step.failed",
      ts: failedAt,
      runId: state.runId,
      stepId: node.id,
      iteration: iter,
      provider: providerId,
      sessionId: capturedSessionId,
      error: message,
      durationMs,
    });
    throw err;
  }

  let structuredData = result.data;
  if (node.output_schema) {
    structuredData = await extractStructuredOutput({
      rawText: result.text,
      preParsed: result.data,
      schemaRef: node.output_schema,
      registry: ctx.registry,
      decisionProviderId: resolveDecisionProvider(undefined, ctx, state),
      cwd: ctx.cwd,
      stepId: node.id,
      mockScript: ctx.mockScript,
    });
  }

  const completedAt = new Date().toISOString();
  const record: StepRecord = {
    id: node.id,
    type: node.kind,
    status: "COMPLETED",
    iteration: iter,
    provider: providerId,
    sessionId: result.sessionId,
    sessionMode,
    degradedFromFork: result.degradedFromFork,
    noop: result.noop,
    outputText: result.text,
    data: structuredData,
    startedAt,
    completedAt,
    durationMs: result.durationMs,
  };

  state.steps[node.id] = record;
  markGateContextDelivered(node.id, gateCtx.gateId, gateCtx.iteration, state);
  ctx.store.writeStepArtifact(state.runId, `${node.id}-iter${iter}`, result.text, record);
  emitRunEvent(ctx, state.runId, {
    type: "step.completed",
    ts: completedAt,
    runId: state.runId,
    stepId: node.id,
    iteration: iter,
    sessionId: result.sessionId,
    degradedFromFork: result.degradedFromFork,
    noop: result.noop,
    durationMs: result.durationMs,
  });
}

export async function executeSynthesize(
  node: FlowNode,
  state: RunState,
  ctx: RunnerContext
): Promise<void> {
  const iter = state.cursor.nodeVisitCounts[node.id] ?? 1;
  const override = state.stepOverrides?.[node.id];
  const providerId = resolveDecisionProvider(override?.provider ?? node.provider, ctx, state);
  const driver = ctx.registry.get(providerId);
  const exprCtx = buildExprContext(state);
  const gateCtx = peekGateContextForNode(node.id, state, ctx.flow);
  const lenses = resolveLenses(
    ctx.lensMap,
    ctx.flow.lenses,
    override?.lenses ?? node.lenses ?? [],
    state.extraLenses,
    gateCtx.decision?.extraLenses ?? []
  );

  const explicitSources = node.from ? (Array.isArray(node.from) ? node.from : [node.from]) : [];
  const inferredSources =
    explicitSources.length > 0
      ? explicitSources
      : ctx.flow.edges.filter((e) => isControlEdge(e) && e.to === node.id).map((e) => e.from);

  const sourceSections: string[] = [];
  for (const srcId of inferredSources) {
    const rec = state.steps[srcId];
    if (rec?.outputText) {
      sourceSections.push(`### Source ${srcId} (${rec.provider ?? "unknown"})\n${rec.outputText}`);
    }
  }

  const effectiveAccess = resolveEffectiveAccess(node, override) ?? "none";
  const readonly = effectiveAccess !== "write";
  driver.validateAccess?.(effectiveAccess);

  const contextInputsText = buildContextInputsForNode({
    flow: ctx.flow,
    node,
    state,
    excludeSourceIds: new Set(inferredSources),
    skipLatestGateOccurrence:
      gateCtx.gateId && gateCtx.iteration
        ? { gateId: gateCtx.gateId, iteration: gateCtx.iteration }
        : undefined,
  });

  const outputSchema = node.output_schema ?? "SynthesizeResult";
  const basePrompt = [
    node.prompt ??
      "Synthesize all upstream findings into deduplicated buckets: actionable, tradeoffs (with conflictSummary when perspectives disagree), scopeRisks, and noopNotes.",
    "## Upstream Inputs",
    sourceSections.join("\n\n") || "(no upstream outputs available)",
  ].join("\n\n");

  const prompt = assemblePrompt({
    basePrompt,
    ctx: exprCtx,
    lenses,
    access: effectiveAccess,
    readonly,
    inject: [state.inject, node.inject, override?.inject].filter(Boolean).join("\n\n") || undefined,
    contextInputsText,
    humanNote: gateCtx.decision?.humanNote,
    outputSchema,
    extraConstraints: buildParallelWriteConstraints({ flow: ctx.flow, node, stepOverrides: state.stepOverrides }),
  });

  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  let capturedSessionId: string | undefined;
  emitRunEvent(ctx, state.runId, {
    type: "step.started",
    ts: startedAt,
    runId: state.runId,
    stepId: node.id,
    stepType: "synthesize",
    provider: providerId,
    iteration: iter,
  });

  const gitBefore = readonly ? await captureGitWorkspaceState(ctx.cwd) : null;

  let res;
  try {
    res = await driver.invoke({
      providerId,
      cwd: ctx.cwd,
      stepId: node.id,
      stepType: "synthesize",
      iteration: iter,
      prompt,
      sessionMode: "fresh",
      access: effectiveAccess,
      readonly,
      model: node.model,
      outputSchema,
      timeoutMs: ctx.timeoutOverrideMs ?? node.timeout_ms,
      idleTimeoutMs: ctx.idleTimeoutOverrideMs,
      signal: ctx.signal,
      mockScript: ctx.mockScript,
      onSessionId: (sid) => {
        capturedSessionId = sid;
      },
      onStream: (chunk) => {
        emitRunEvent(ctx, state.runId, {
          type: "step.stream",
          ts: new Date().toISOString(),
          runId: state.runId,
          stepId: node.id,
          stream: chunk.stream,
          chunk: chunk.chunk,
        });
      },
    });

    if (readonly && gitBefore?.status === "ok") {
      const gitAfter = await captureGitWorkspaceState(ctx.cwd);
      if (gitAfter.status === "ok" && gitAfter.snapshot !== gitBefore.snapshot) {
        throw new Error(`Readonly guard violated on node '${node.id}': workspace dirty state changed.`);
      }
      if (gitAfter.status === "error") {
        throw new Error(`Readonly guard failed to inspect git state on node '${node.id}': ${gitAfter.message}`);
      }
    }
  } catch (err) {
    const failedAt = new Date().toISOString();
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - startedMs;
    state.steps[node.id] = {
      id: node.id,
      type: "synthesize",
      status: "FAILED",
      iteration: iter,
      provider: providerId,
      sessionId: capturedSessionId,
      sessionMode: "fresh",
      error: message,
      startedAt,
      completedAt: failedAt,
      durationMs,
    };
    emitRunEvent(ctx, state.runId, {
      type: "step.failed",
      ts: failedAt,
      runId: state.runId,
      stepId: node.id,
      iteration: iter,
      provider: providerId,
      sessionId: capturedSessionId,
      error: message,
      durationMs,
    });
    throw err;
  }

  const structured = await extractStructuredOutput({
    rawText: res.text,
    preParsed: res.data,
    schemaRef: outputSchema,
    registry: ctx.registry,
    decisionProviderId: providerId,
    cwd: ctx.cwd,
    stepId: node.id,
    mockScript: ctx.mockScript,
  });

  const completedAt = new Date().toISOString();
  const record: StepRecord = {
    id: node.id,
    type: "synthesize",
    status: "COMPLETED",
    iteration: iter,
    provider: providerId,
    sessionMode: "fresh",
    outputText: res.text,
    data: structured,
    startedAt,
    completedAt,
    durationMs: res.durationMs,
  };

  state.steps[node.id] = record;
  markGateContextDelivered(node.id, gateCtx.gateId, gateCtx.iteration, state);
  ctx.store.writeStepArtifact(state.runId, `${node.id}-iter${iter}`, res.text, record);
  emitRunEvent(ctx, state.runId, {
    type: "step.completed",
    ts: completedAt,
    runId: state.runId,
    stepId: node.id,
    iteration: iter,
    durationMs: res.durationMs,
  });
}
