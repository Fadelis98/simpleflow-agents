import {
  DEFAULT_GATE_ACTIONS,
  isContextEdge,
  type Flow,
  type FlowNode,
  type GateDecision,
  type GateHistoryEntry,
  type GateReviewItemSummary,
  type PendingGate,
  type RunState,
} from "../contracts/index.js";
import type { RunStore } from "../store/index.js";
import { emitRunEvent, type RunnerContext } from "./step-executors.js";
import { buildGateContext } from "./step-helpers.js";

const MAX_CONTEXT_SECTION_CHARS = 8_000;

function clipContextText(text: string, maxChars = MAX_CONTEXT_SECTION_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n...[truncated ${trimmed.length - maxChars} chars]`;
}

export function gateDeliveryKey(gateId: string, iteration: number, targetId: string): string {
  return `${gateId}#${iteration}->${targetId}`;
}

export function buildGateHistoryEntry(
  pending: PendingGate,
  decision: GateDecision,
  resolvedAt: string
): GateHistoryEntry {
  const iteration = pending.iteration ?? 1;
  const selectedItems: GateReviewItemSummary[] = [];
  const unselectedItems: GateReviewItemSummary[] = [];

  if (pending.review) {
    const allItems = [
      ...pending.review.actionable,
      ...pending.review.tradeoffs,
      ...pending.review.scopeRisks,
    ];
    const seenIds = new Set<string>();
    for (const item of allItems) {
      if (seenIds.has(item.id)) {
        throw new Error(
          `Gate '${pending.stepId}' review contains duplicate finding ID '${item.id}' across buckets.`
        );
      }
      seenIds.add(item.id);
    }

    const unknownSelected = decision.selectedItemIds.filter((id) => !seenIds.has(id));
    if (unknownSelected.length > 0) {
      throw new Error(
        `Gate '${pending.stepId}' selectedItemIds contains unknown ID(s): [${unknownSelected.join(", ")}].`
      );
    }

    const chosenSet = new Set(decision.selectedItemIds);
    for (const item of allItems) {
      const summary: GateReviewItemSummary = {
        id: item.id,
        bucket: item.bucket,
        title: item.title,
      };
      if (chosenSet.has(item.id)) {
        selectedItems.push(summary);
      } else {
        unselectedItems.push(summary);
      }
    }
  }

  return {
    gateId: pending.stepId,
    iteration,
    action: decision.action,
    decision,
    reviewFrom: pending.reviewFrom,
    selectedItems,
    unselectedItems,
    resolvedAt,
  };
}

export function truncateGateHistoryForFork(
  gateHistory: GateHistoryEntry[] | undefined,
  keepStepIds: Set<string>,
  nodeVisitCounts: Record<string, number>
): GateHistoryEntry[] | undefined {
  if (!gateHistory || gateHistory.length === 0) return undefined;
  const kept = gateHistory.filter(
    (entry) => keepStepIds.has(entry.gateId) && entry.iteration <= (nodeVisitCounts[entry.gateId] ?? 0)
  );
  return kept.length > 0 ? kept : undefined;
}

function formatGateHistoryEntries(gateId: string, entries: GateHistoryEntry[]): string {
  const blocks = entries.map((entry) => {
    const lines = [`#### Round ${entry.iteration} (action=${entry.action})`];
    if (entry.selectedItems.length > 0) {
      lines.push(
        `Adopted items: ${entry.selectedItems.map((i) => `[${i.id}] (${i.bucket}) ${i.title}`).join("; ")}`
      );
    } else if (entry.decision.selectedItemIds.length > 0) {
      lines.push(`Adopted item IDs: ${entry.decision.selectedItemIds.join(", ")}`);
    }
    if (entry.unselectedItems.length > 0) {
      lines.push(
        `NOT selected / deferred by human (do not re-promote unless newly broken): ${entry.unselectedItems
          .map((i) => `[${i.id}] (${i.bucket}) ${i.title}`)
          .join("; ")}`
      );
    }
    if (entry.decision.humanNote?.trim()) {
      lines.push(`Human guidance: ${entry.decision.humanNote.trim()}`);
    }
    return lines.join("\n");
  });

  return `### Context from Gate '${gateId}' (Cumulative Decisions)\n${clipContextText(blocks.join("\n\n"))}`;
}

export function buildContextInputsForNode(opts: {
  flow: Flow;
  node: FlowNode;
  state: RunState;
  excludeSourceIds?: Set<string>;
  skipLatestGateOccurrence?: { gateId: string; iteration: number };
}): string | undefined {
  const { flow, node, state, excludeSourceIds, skipLatestGateOccurrence } = opts;
  const incomingContextSources = flow.edges
    .filter((e) => isContextEdge(e) && e.to === node.id)
    .map((e) => e.from);

  if (incomingContextSources.length === 0) return undefined;

  const seenSources = new Set<string>();
  const sections: string[] = [];

  for (const srcId of incomingContextSources) {
    if (seenSources.has(srcId)) continue;
    seenSources.add(srcId);
    if (excludeSourceIds?.has(srcId)) continue;

    const srcNode = flow.nodes.find((n) => n.id === srcId);
    if (srcNode?.kind === "gate") {
      let entries = (state.gateHistory ?? []).filter((h) => h.gateId === srcId);
      // Fallback for legacy states lacking gateHistory
      if (entries.length === 0) {
        const rec = state.steps[srcId];
        if (rec?.decision) {
          entries = [
            {
              gateId: srcId,
              iteration: rec.iteration ?? 1,
              action: rec.decision.action,
              decision: rec.decision,
              selectedItems: [],
              unselectedItems: [],
              resolvedAt: rec.completedAt ?? rec.startedAt,
            },
          ];
        }
      }

      if (skipLatestGateOccurrence && skipLatestGateOccurrence.gateId === srcId) {
        entries = entries.filter((e) => e.iteration !== skipLatestGateOccurrence.iteration);
      }

      if (entries.length > 0) {
        sections.push(formatGateHistoryEntries(srcId, entries));
      }
      continue;
    }

    const rec = state.steps[srcId];
    if (!rec || rec.status !== "COMPLETED") continue;
    const body = rec.outputText?.trim() || (rec.data !== undefined ? JSON.stringify(rec.data, null, 2) : "");
    if (!body) continue;

    sections.push(
      `### Context from '${srcId}' (${rec.type}${rec.iteration ? `, iter #${rec.iteration}` : ""})\n${clipContextText(body)}`
    );
  }

  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

export function pauseRunAtGate(
  node: FlowNode,
  state: RunState,
  ctx: RunnerContext,
  store: RunStore
): void {
  const now = new Date().toISOString();
  const iter = state.cursor.nodeVisitCounts[node.id] ?? 1;
  const { reviewFrom, review, upstream, routes } = buildGateContext(ctx.flow, node, state, store);
  const allowedActions =
    node.allowed_actions && node.allowed_actions.length > 0 ? node.allowed_actions : DEFAULT_GATE_ACTIONS;

  const pendingGate: PendingGate = {
    stepId: node.id,
    prompt: node.prompt,
    reviewFrom,
    review,
    upstream: upstream.length > 0 ? upstream : undefined,
    routes: routes.length > 0 ? routes : undefined,
    allowedActions,
    iteration: iter,
    requestedAt: now,
  };

  state.status = "WAITING_HUMAN";
  state.currentStep = node.id;
  state.pendingGate = pendingGate;
  state.steps[node.id] = {
    id: node.id,
    type: "gate",
    status: "WAITING_HUMAN",
    iteration: iter,
    startedAt: now,
  };
  state.updatedAt = now;

  store.writeState(state);
  emitRunEvent(ctx, state.runId, {
    type: "gate.waiting",
    ts: now,
    runId: state.runId,
    stepId: node.id,
    iteration: iter,
    pendingGate,
  });
}
