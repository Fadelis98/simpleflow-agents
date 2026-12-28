import { existsSync } from "node:fs";
import {
  DEFAULT_GATE_ACTIONS,
  isContextEdge,
  isControlEdge,
  resolveEffectiveAccess,
  type Flow,
  type FlowNode,
  type GateDecision,
  type GateRouteHint,
  type GateUpstreamItem,
  type Lens,
  type NodeAccess,
  type RunState,
  type StepOverride,
  type SynthesizeResult,
} from "../contracts/index.js";
import { extractReferencedInputKeys } from "../dsl/index.js";
import type { ExprContext } from "../expr.js";
import { captureGitWorkspaceState, type GitWorkspaceSnapshotResult } from "../providers/index.js";
import type { RunStore } from "../store/index.js";

export function buildVisitsMap(
  nodeVisitCounts: Record<string, number> | undefined,
  flow?: Pick<Flow, "nodes">
): Record<string, number> {
  const visits: Record<string, number> = {};
  if (flow) {
    for (const node of flow.nodes) {
      visits[node.id] = nodeVisitCounts?.[node.id] ?? 0;
    }
  }
  if (nodeVisitCounts) {
    for (const [id, count] of Object.entries(nodeVisitCounts)) {
      visits[id] = count;
    }
  }
  return visits;
}

export function buildExprContext(state: RunState, flow?: Flow): ExprContext {
  const packName = flow?.pack ?? state.flowPack;
  const packResources = flow?.resourcesDir ?? state.flowResourcesDir ?? "";
  return {
    input: state.input ?? {},
    state: {
      runId: state.runId,
      flowId: state.flowId,
      status: state.status,
    },
    steps: state.steps,
    visits: buildVisitsMap(state.cursor.nodeVisitCounts, flow),
    ...(packName ? { pack: { name: packName, resources: packResources } } : {}),
  };
}

export function resolveLenses(
  lensMap: Map<string, Lens>,
  flowLenses: string[],
  stepLenses: string[],
  runExtraLenses: string[],
  gateExtraLenses: string[]
): Lens[] {
  const orderedIds = [...flowLenses, ...stepLenses, ...runExtraLenses, ...gateExtraLenses];
  const seen = new Set<string>();
  const resolved: Lens[] = [];
  for (const id of orderedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const found = lensMap.get(id);
    if (!found) {
      throw new Error(`Referenced lens '${id}' not found in presets, .simpleflow/lenses, or inline lenses.`);
    }
    resolved.push(found);
  }
  return resolved;
}

export function formatSelectedFindings(
  review: SynthesizeResult | undefined,
  decision: GateDecision | undefined
): string | undefined {
  if (!review || !decision || decision.selectedItemIds.length === 0) return undefined;
  const chosen = new Set(decision.selectedItemIds);
  const all = [...review.actionable, ...review.tradeoffs, ...review.scopeRisks];
  const picked = all.filter((item) => chosen.has(item.id));
  if (picked.length === 0) return undefined;
  return picked
    .map(
      (f) =>
        `- [${f.id}] (${f.bucket}/${f.severity}) ${f.title}: ${f.detail}${f.conflictSummary ? ` (Conflict: ${f.conflictSummary})` : ""}`
    )
    .join("\n");
}

export function truncatePreview(text: string, maxChars = 600): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…`;
}

function resolveGateReviewSource(flow: Flow, gateNode: FlowNode): string | undefined {
  return (
    gateNode.review_from ??
    flow.edges
      .filter((e) => isControlEdge(e) && e.to === gateNode.id)
      .map((e) => flow.nodes.find((n) => n.id === e.from))
      .find((n) => n?.kind === "synthesize")?.id
  );
}

export function buildGateContext(
  flow: Flow,
  gateNode: FlowNode,
  state: RunState,
  store: RunStore
): {
  reviewFrom?: string;
  review?: SynthesizeResult;
  upstream: GateUpstreamItem[];
  routes: GateRouteHint[];
} {
  const reviewFrom = resolveGateReviewSource(flow, gateNode);
  const reviewStep = reviewFrom ? state.steps[reviewFrom] : undefined;
  const review = reviewStep?.data as SynthesizeResult | undefined;

  const incomingIds = [
    ...(gateNode.review_from ? [gateNode.review_from] : []),
    ...flow.edges.filter((e) => isControlEdge(e) && e.to === gateNode.id).map((e) => e.from),
  ];
  const seen = new Set<string>();
  const upstream: GateUpstreamItem[] = [];
  for (const id of incomingIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const rec = state.steps[id];
    if (!rec) continue;
    const stepKey = `${rec.id}-iter${rec.iteration ?? 1}`;
    const artifactCandidate = store.stepOutputPath(state.runId, stepKey);
    const artifactPath = existsSync(artifactCandidate) ? artifactCandidate : undefined;
    const summaryText =
      rec.outputText?.trim() ||
      (rec.data !== undefined ? JSON.stringify(rec.data) : `(${rec.status})`);
    upstream.push({
      stepId: rec.id,
      type: rec.type,
      provider: rec.provider,
      summary: truncatePreview(summaryText, 600),
      artifactPath,
      data: rec.data,
    });
  }

  const routes: GateRouteHint[] = flow.edges
    .filter((e) => isControlEdge(e) && e.from === gateNode.id)
    .map((e) => ({
      to: e.to,
      ...(e.when !== undefined ? { when: e.when } : {}),
      ...(e.label !== undefined ? { label: e.label } : {}),
    }));

  return { reviewFrom, review, upstream, routes };
}

export function peekGateContextForNode(
  nodeId: string,
  state: RunState,
  flow: Flow
): {
  gateId?: string;
  iteration?: number;
  decision?: GateDecision;
  review?: SynthesizeResult;
} {
  const gateStepId = state.cursor.pendingGateInjections?.[nodeId];
  if (!gateStepId) return {};

  const gateRec = state.steps[gateStepId];
  if (!gateRec?.decision) return {};

  const iteration = gateRec.iteration ?? 1;
  const deliveryKey = `${gateStepId}#${iteration}->${nodeId}`;
  if (state.cursor.deliveredGateOccurrences?.[deliveryKey]) {
    return {};
  }

  const gateNode = flow.nodes.find((n) => n.id === gateStepId);
  const reviewFrom = gateNode ? resolveGateReviewSource(flow, gateNode) : undefined;
  const review = reviewFrom ? (state.steps[reviewFrom]?.data as SynthesizeResult | undefined) : undefined;

  return {
    gateId: gateStepId,
    iteration,
    decision: gateRec.decision,
    review,
  };
}

export function markGateContextDelivered(
  nodeId: string,
  gateId: string | undefined,
  iteration: number | undefined,
  state: RunState
): void {
  if (!gateId) return;
  if (state.cursor.pendingGateInjections?.[nodeId] === gateId) {
    delete state.cursor.pendingGateInjections[nodeId];
  }
  const deliveryKey = `${gateId}#${iteration ?? 1}->${nodeId}`;
  state.cursor.deliveredGateOccurrences = {
    ...(state.cursor.deliveredGateOccurrences ?? {}),
    [deliveryKey]: true,
  };
}

export function consumeGateContextForNode(
  nodeId: string,
  state: RunState,
  flow: Flow
): {
  gateId?: string;
  iteration?: number;
  decision?: GateDecision;
  review?: SynthesizeResult;
} {
  const ctx = peekGateContextForNode(nodeId, state, flow);
  markGateContextDelivered(nodeId, ctx.gateId, ctx.iteration, state);
  return ctx;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface DryRunStepSummary {
  id: string;
  type: string;
  provider?: string;
  effectiveProvider?: string;
  access?: NodeAccess;
  accessEffect?: string;
  sessionMode?: string;
  sessionFrom?: string | string[];
  lenses?: string[];
  contextInputs?: string[];
  inputRefs?: string[];
  reviewFrom?: string;
  routedActions?: string[];
  terminalActions?: string[];
  cmd?: string[];
  sha256?: string;
}

export function describeDriverAccessEffect(driverKind: string | undefined, access: NodeAccess | undefined): string | undefined {
  if (!access || !driverKind) return undefined;
  switch (driverKind) {
    case "claude":
      if (access === "none") return "claude: zero tools (--tools \"\" --strict-mcp-config)";
      if (access === "readonly") return "claude: Read,Glob,Grep,Bash (strict MCP, best-effort readonly)";
      return "claude: full workspace write + tools";
    case "codex":
      if (access === "readonly") return "codex: OS sandbox read-only (-s read-only, approval_policy=never)";
      return "codex: OS sandbox workspace-write (-s workspace-write, approval_policy=never; .git is read-only)";
    case "pi":
      if (access === "none") return "pi: zero tools (--no-tools)";
      if (access === "readonly") return "pi: read,bash,grep,find,ls (best-effort readonly)";
      return "pi: workspace write + tools";
    case "antigravity":
      if (access === "none") return "antigravity: --settings deny all tools (best-effort no-edit)";
      if (access === "readonly")
        return "antigravity: --settings allow read_file,command; deny write_file,edit_file (+ linked worktree git-dir RO; best-effort readonly)";
      return "antigravity: --mode auto workspace write + tools";
    case "dsh":
      if (access === "none")
        return "dsh: --permission-mode read-only --approval-policy never + temp --patch disabling all 15 tool plugins (hard zero-tool)";
      if (access === "readonly")
        return "dsh: --permission-mode read-only --approval-policy never (best-effort readonly)";
      return "dsh: --permission-mode workspace-write --approval-policy never";
    case "qwen":
      if (access === "none") return "qwen: zero tools (--tools \"\" --strict-mcp-config)";
      if (access === "readonly") return "qwen: Read,Glob,Grep,Bash (--tools/--allowed-tools + strict MCP, best-effort readonly)";
      return "qwen: --permission-mode bypass_permissions (workspace write + tools)";
    case "mock":
      return `mock: simulated ${access}`;
    default:
      return `${driverKind}: cli (${access})`;
  }
}

function classifyGateActions(flow: Flow, gateNode: FlowNode): { routedActions: string[]; terminalActions: string[] } {
  const allowed = gateNode.allowed_actions && gateNode.allowed_actions.length > 0 ? gateNode.allowed_actions : DEFAULT_GATE_ACTIONS;
  const outEdges = flow.edges.filter((e) => isControlEdge(e) && e.from === gateNode.id);
  const hasUnconditionalEdge = outEdges.some((e) => !e.when || !e.when.trim());
  const routedActions: string[] = [];
  const terminalActions: string[] = [];

  for (const action of allowed) {
    if (action === "abort") {
      terminalActions.push(action);
      continue;
    }
    const matched =
      hasUnconditionalEdge ||
      outEdges.some((e) => {
        const w = e.when ?? "";
        return w.includes(`'${action}'`) || w.includes(`"${action}"`);
      });
    if (matched) {
      routedActions.push(action);
    } else {
      terminalActions.push(action);
    }
  }
  return { routedActions, terminalActions };
}

export function validateStepOverrides(
  stepOverrides: Record<string, StepOverride> | undefined,
  lensIds: Set<string>,
  validateProvider: (providerId: string) => void
): void {
  if (!stepOverrides) return;
  for (const [targetId, ov] of Object.entries(stepOverrides)) {
    if (ov.provider) validateProvider(ov.provider);
    for (const id of ov.lenses ?? []) {
      if (!lensIds.has(id)) {
        throw new Error(`Step override '${targetId}' references unknown lens '${id}'.`);
      }
    }
  }
}

export function collectDryRunSteps(
  flow: Flow,
  validateProvider: (providerId: string) => { kind?: string; validateAccess?(access: NodeAccess): void },
  defaults?: { codingProvider: string; decisionProvider: string; stepOverrides?: Record<string, StepOverride> }
): DryRunStepSummary[] {
  return flow.nodes.map((node) => {
    const override = defaults?.stepOverrides?.[node.id];
    const effectiveProvider =
      node.kind === "gate" || node.kind === "check"
        ? undefined
        : override?.provider ??
          node.provider ??
          (node.kind === "synthesize" ? defaults?.decisionProvider : defaults?.codingProvider);
    const effectiveAccess =
      node.kind === "gate" || node.kind === "check" ? undefined : resolveEffectiveAccess(node, override);
    let driverKind: string | undefined;
    if (node.kind !== "gate" && node.kind !== "check" && effectiveProvider) {
      const driver = validateProvider(effectiveProvider);
      driverKind = driver.kind;
      if (effectiveAccess) {
        driver.validateAccess?.(effectiveAccess);
      }
    } else if (node.provider) {
      driverKind = validateProvider(node.provider).kind;
    }

    const contextInputs = [
      ...new Set(flow.edges.filter((e) => isContextEdge(e) && e.to === node.id).map((e) => e.from)),
    ];
    const inputRefs = [...extractReferencedInputKeys(node.prompt), ...extractReferencedInputKeys(node.inject)];
    const uniqueInputRefs = [...new Set(inputRefs)];

    if (node.kind === "check") {
      return {
        id: node.id,
        type: node.kind,
        ...(node.cmd ? { cmd: node.cmd } : {}),
        ...(node.sha256 ? { sha256: node.sha256 } : {}),
        ...(contextInputs.length > 0 ? { contextInputs } : {}),
        ...(uniqueInputRefs.length > 0 ? { inputRefs: uniqueInputRefs } : {}),
      };
    }

    if (node.kind === "gate") {
      const { routedActions, terminalActions } = classifyGateActions(flow, node);
      const reviewFrom = resolveGateReviewSource(flow, node);
      return {
        id: node.id,
        type: node.kind,
        ...(reviewFrom ? { reviewFrom } : {}),
        routedActions,
        terminalActions,
        ...(uniqueInputRefs.length > 0 ? { inputRefs: uniqueInputRefs } : {}),
      };
    }

    const sessionMode = node.kind === "synthesize" ? "fresh" : (node.session_mode ?? "fresh");
    const accessEffect = describeDriverAccessEffect(driverKind, effectiveAccess);

    return {
      id: node.id,
      type: node.kind,
      provider: override?.provider ?? node.provider,
      ...(effectiveProvider ? { effectiveProvider } : {}),
      ...(effectiveAccess ? { access: effectiveAccess } : {}),
      ...(accessEffect ? { accessEffect } : {}),
      sessionMode,
      ...(node.session_from ? { sessionFrom: node.session_from } : {}),
      lenses: override?.lenses ?? node.lenses,
      ...(contextInputs.length > 0 ? { contextInputs } : {}),
      ...(uniqueInputRefs.length > 0 ? { inputRefs: uniqueInputRefs } : {}),
    };
  });
}

export function resolveSessionSource(
  sessionFrom: string | string[] | undefined,
  steps: RunState["steps"]
): { sessionId?: string; resumeSummary?: string } {
  if (!sessionFrom) return {};
  const candidates = Array.isArray(sessionFrom) ? sessionFrom : [sessionFrom];
  const matches = candidates
    .map((id) => steps[id])
    .filter((rec): rec is NonNullable<typeof rec> => Boolean(rec?.sessionId))
    .sort((a, b) => (b.completedAt ?? b.startedAt).localeCompare(a.completedAt ?? a.startedAt));
  const best = matches[0];
  return best ? { sessionId: best.sessionId, resumeSummary: best.outputText } : {};
}

export async function verifyDriverResult(
  node: FlowNode,
  providerId: string,
  text: string | undefined,
  readonly: boolean,
  gitBefore: GitWorkspaceSnapshotResult | null,
  cwd: string
): Promise<void> {
  if (!text || !text.trim()) {
    throw new Error(`Step '${node.id}' (provider '${providerId}') returned an empty response.`);
  }
  if (readonly && gitBefore?.status === "ok") {
    const gitAfter = await captureGitWorkspaceState(cwd);
    if (gitAfter.status === "ok" && gitAfter.snapshot !== gitBefore.snapshot) {
      throw new Error(`Readonly guard violated on node '${node.id}': workspace dirty state changed.`);
    }
    if (gitAfter.status === "error") {
      throw new Error(`Readonly guard failed to inspect git state on node '${node.id}': ${gitAfter.message}`);
    }
  }
}
