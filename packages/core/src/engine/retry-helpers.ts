import type { Flow, FlowNode, RunState } from "../contracts/index.js";
import { extractSessionIdFromLine } from "../providers/index.js";
import type { RunStore } from "../store/index.js";
import { executeCheck } from "./check-executor.js";
import { evaluateOutgoingEdges } from "./graph-scheduler.js";
import {
  emitRunEvent,
  executeAgent,
  executeSynthesize,
  resolveCodingProvider,
  resolveDecisionProvider,
  type RetryStepOverride,
  type RunnerContext,
} from "./step-executors.js";
import { buildExprContext, mapWithConcurrency } from "./step-helpers.js";

export type RetryMode = "resume" | "fresh";

export interface RetryNodePlan {
  node: FlowNode;
  providerId: string;
  requestedMode: RetryMode;
  effectiveMode: RetryMode;
  sessionId?: string;
  fallbackReason?: string;
}

export interface RetryPlan {
  runId: string;
  flowId: string;
  requestedMode: RetryMode;
  frontierNodeIds: string[];
  reusedNodeIds: string[];
  retryNodes: RetryNodePlan[];
}

export function recoverSessionIdForStep(
  store: RunStore,
  state: RunState,
  stepId: string
): string | undefined {
  const existing = state.steps[stepId]?.sessionId;
  if (existing) return existing;

  // Fallback for runs interrupted before sessionId was persisted onto state.steps:
  // scan events.jsonl for the latest session_id / thread_id emitted on stdout for this step.
  const events = store.loadEvents(state.runId);
  let lastSessionId: string | undefined;
  for (const evt of events) {
    if (evt.type === "step.completed" && evt.stepId === stepId && evt.sessionId) {
      lastSessionId = evt.sessionId;
    } else if (evt.type === "step.failed" && evt.stepId === stepId && evt.sessionId) {
      lastSessionId = evt.sessionId;
    } else if (evt.type === "step.stream" && evt.stepId === stepId && evt.stream === "stdout") {
      for (const line of evt.chunk.split(/\r?\n/)) {
        const sid = extractSessionIdFromLine(line);
        if (sid) lastSessionId = sid;
      }
    }
  }
  return lastSessionId;
}

export function resolveRetryPlan(
  flow: Flow,
  state: RunState,
  ctx: RunnerContext,
  opts?: {
    mode?: RetryMode;
    stepIds?: string[];
  }
): RetryPlan {
  const requestedMode: RetryMode = opts?.mode ?? "resume";
  if (state.status !== "FAILED" && !(opts?.stepIds && opts.stepIds.length > 0 && state.status === "ABORTED")) {
    throw new Error(
      `Run '${state.runId}' is in status '${state.status}' and cannot be retried (expected FAILED).`
    );
  }

  const nodeMap = new Map(flow.nodes.map((n) => [n.id, n]));
  const explicitIds = (opts?.stepIds ?? []).map((s) => s.trim()).filter(Boolean);
  const currentBatchIds = (state.currentStep ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const frontierNodeIds = explicitIds.length > 0 ? explicitIds : currentBatchIds;
  if (frontierNodeIds.length === 0) {
    throw new Error(
      `Run '${state.runId}' has no recorded failed frontier steps. Specify '--step <node_id>' explicitly.`
    );
  }

  const explicitSet = new Set(explicitIds);
  const reusedNodeIds: string[] = [];
  const retryNodes: RetryNodePlan[] = [];

  for (const id of frontierNodeIds) {
    const node = nodeMap.get(id);
    if (!node) {
      const known = flow.nodes.map((n) => n.id).join(", ");
      throw new Error(`Node '${id}' not found in flow '${flow.id}'. Nodes: [${known}].`);
    }
    if (node.kind === "gate") {
      throw new Error(`Node '${id}' is a gate node; use 'simpleflow resume' instead of 'retry'.`);
    }

    const existingRec = state.steps[id];
    const currentVisit = state.cursor.nodeVisitCounts[id] ?? 1;
    const completedThisVisit =
      existingRec?.status === "COMPLETED" && (existingRec.iteration ?? 1) >= currentVisit;

    if (!explicitSet.has(id) && completedThisVisit) {
      reusedNodeIds.push(id);
      continue;
    }

    if (node.kind === "check") {
      retryNodes.push({
        node,
        providerId: "check",
        requestedMode,
        effectiveMode: "fresh",
      });
      continue;
    }

    const override = state.stepOverrides?.[id];
    const providerId =
      node.kind === "synthesize"
        ? resolveDecisionProvider(override?.provider ?? node.provider, ctx, state)
        : resolveCodingProvider(override?.provider ?? node.provider, ctx, state);
    const driver = ctx.registry.get(providerId);

    const sessionId =
      node.kind === "synthesize" ? undefined : recoverSessionIdForStep(ctx.store, state, id);

    let effectiveMode: RetryMode = requestedMode;
    let fallbackReason: string | undefined;
    if (requestedMode === "resume") {
      if (node.kind === "synthesize") {
        effectiveMode = "fresh";
        fallbackReason = "synthesize_stateless";
      } else if (!driver.capabilities.supportsResume) {
        effectiveMode = "fresh";
        fallbackReason = "provider_no_resume";
      } else if (!sessionId) {
        effectiveMode = "fresh";
        fallbackReason = "no_captured_session";
      }
    }

    retryNodes.push({
      node,
      providerId,
      requestedMode,
      effectiveMode,
      sessionId: effectiveMode === "resume" ? sessionId : undefined,
      fallbackReason,
    });
  }

  if (retryNodes.length === 0) {
    throw new Error(
      `All frontier step(s) [${frontierNodeIds.join(", ")}] are already COMPLETED. Specify '--step <node_id>' to force re-running a step.`
    );
  }

  return {
    runId: state.runId,
    flowId: flow.id,
    requestedMode,
    frontierNodeIds,
    reusedNodeIds,
    retryNodes,
  };
}

export async function runBatchWithAbort(
  entries: Array<{ node: FlowNode; retryOverride?: RetryStepOverride }>,
  state: RunState,
  ctx: RunnerContext
): Promise<void> {
  const batchController = new AbortController();
  const parentSignal = ctx.signal;
  const onParentAbort = () => batchController.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      batchController.abort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const batchCtx: RunnerContext = { ...ctx, signal: batchController.signal };
  let firstError: unknown;
  let hasError = false;
  const batchNodes = entries.map((e) => e.node);
  try {
    await mapWithConcurrency(entries, ctx.flow.concurrency ?? 4, async ({ node, retryOverride }) => {
      if (batchController.signal.aborted) return;
      try {
        if (node.kind === "agent") {
          await executeAgent(node, state, batchCtx, retryOverride, batchNodes);
        } else if (node.kind === "synthesize") {
          await executeSynthesize(node, state, batchCtx);
        } else if (node.kind === "check") {
          await executeCheck(node, state, batchCtx);
        }
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        if (!batchController.signal.aborted) {
          batchController.abort();
        }
      }
    });
    if (hasError) {
      throw firstError;
    }
  } finally {
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

export async function executeRetryBatch(
  plan: RetryPlan,
  state: RunState,
  ctx: RunnerContext
): Promise<boolean> {
  const now = new Date().toISOString();
  state.status = "RUNNING";
  state.error = undefined;
  state.currentStep = plan.frontierNodeIds.join(",");
  state.updatedAt = now;
  ctx.store.writeState(state);

  emitRunEvent(ctx, state.runId, {
    type: "run.retried",
    ts: now,
    runId: state.runId,
    mode: plan.requestedMode,
    stepIds: plan.retryNodes.map((n) => n.node.id),
    reusedStepIds: plan.reusedNodeIds,
  });

  try {
    await runBatchWithAbort(
      plan.retryNodes.map((item) => ({
        node: item.node,
        retryOverride: { mode: item.effectiveMode, sessionId: item.sessionId },
      })),
      state,
      ctx
    );
    advanceBatchEdges(plan.frontierNodeIds, state, ctx);
    return true;
  } catch (err) {
    const failTs = new Date().toISOString();
    const message = err instanceof Error ? err.message : String(err);
    state.status = "FAILED";
    state.error = message;
    state.updatedAt = failTs;
    ctx.store.writeState(state);
    emitRunEvent(ctx, state.runId, { type: "run.failed", ts: failTs, runId: state.runId, error: message });
    return false;
  }
}

export function advanceBatchEdges(
  nodeIds: string[],
  state: RunState,
  ctx: RunnerContext
): void {
  const exprCtx = buildExprContext(state, ctx.flow);
  const nextIds: string[] = [];
  const edgeTs = new Date().toISOString();
  for (const nodeId of nodeIds) {
    state.cursor.executionOrder.push(nodeId);
    const { firedEdges, nextNodeIds } = evaluateOutgoingEdges(ctx.flow, nodeId, exprCtx, state.cursor);
    for (const edge of firedEdges) {
      emitRunEvent(ctx, state.runId, {
        type: "edge.fired",
        ts: edgeTs,
        runId: state.runId,
        edgeId: edge.id,
        from: edge.from,
        to: edge.to,
      });
    }
    nextIds.push(...nextNodeIds);
  }
  state.cursor.readyQueue = [...state.cursor.readyQueue, ...nextIds];
  state.updatedAt = new Date().toISOString();
  ctx.store.writeState(state);
}

