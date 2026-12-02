import { randomUUID } from "node:crypto";
import {
  applyNodeKindDefaults,
  DEFAULT_GATE_ACTIONS,
  GateDecisionSchema,
  type Flow,
  type FlowNode,
  type GateDecision,
  type InlineLens,
  type PendingGate,
  type RunEvent,
  type RunState,
  type SimpleFlowConfig,
  type StepRecord,
  type SynthesizeResult,
} from "../contracts/index.js";
import { formatFlowScript } from "../dsl/index.js";
import { emitRunEvent, executeAgentOrProbe, executeSynthesize, type RunnerContext } from "../engine/index.js";
import { ProviderRegistry, type MockStepBehavior } from "../providers/index.js";
import { loadConfig, loadLenses, RunStore } from "../store/index.js";
import type {
  AgentNodeOptions,
  GateNodeOptions,
  ProbeNodeOptions,
  SynthesizeNodeOptions,
} from "./flow-builder.js";

export interface SimpleFlowClientOptions {
  cwd: string;
  flowId?: string;
  flowName?: string;
  codingProvider?: string;
  decisionProvider?: string;
  presetsDir?: string;
  runsDir?: string;
  runId?: string;
  input?: Record<string, unknown>;
  lenses?: string[];
  inlineLenses?: InlineLens[];
  inject?: string;
  config?: SimpleFlowConfig;
  registry?: ProviderRegistry;
  mockScript?: Record<string, MockStepBehavior>;
  onEvent?: (event: RunEvent) => void;
  onGate?: (pending: PendingGate) => Promise<GateDecision> | GateDecision;
}

export type GateCallResult =
  | { status: "RESOLVED"; decision: GateDecision }
  | { status: "WAITING_HUMAN"; pendingGate: PendingGate };

export class SimpleFlowClient {
  private readonly store: RunStore;
  private readonly flow: Flow;
  private readonly state: RunState;
  private readonly ctx: RunnerContext;
  private seq = 0;
  private lastNodeId: string | undefined;

  constructor(private readonly opts: SimpleFlowClientOptions) {
    const config = opts.config ?? loadConfig(opts.cwd);
    const registry = opts.registry ?? new ProviderRegistry(config);
    this.store = new RunStore(opts.cwd, opts.runsDir);
    const lenses = loadLenses({ cwd: opts.cwd, presetsDir: opts.presetsDir });
    const lensMap = new Map(lenses.map((l) => [l.id, l]));
    for (const inline of opts.inlineLenses ?? []) {
      lensMap.set(inline.id, { ...inline, source: "inline" });
    }

    const now = new Date().toISOString();
    const flowId = opts.flowId ?? "imperative-script";
    const flowName = opts.flowName ?? flowId;
    const runId = opts.runId ?? `run-${now.slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;

    this.flow = {
      id: flowId,
      name: flowName,
      description: "Programmatic SimpleFlow SDK session",
      version: "1",
      default_coding_provider: opts.codingProvider,
      default_decision_provider: opts.decisionProvider,
      max_steps: 50,
      concurrency: 4,
      lenses: opts.lenses ?? [],
      inlineLenses: opts.inlineLenses ?? [],
      nodes: [
        {
          id: "session_init",
          kind: "agent",
          prompt: "placeholder",
          lenses: [],
        },
      ],
      edges: [],
      source: "inline",
    };
    this.flow.nodes = [];

    this.state = {
      runId,
      flowId,
      flowName,
      cwd: opts.cwd,
      status: "RUNNING",
      input: opts.input ?? {},
      extraLenses: opts.lenses ?? [],
      inject: opts.inject,
      codingProviderOverride: opts.codingProvider,
      decisionProviderOverride: opts.decisionProvider,
      cursor: {
        readyQueue: [],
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

    this.ctx = {
      cwd: opts.cwd,
      flow: this.flow,
      config,
      registry,
      store: this.store,
      lensMap,
      mockScript: opts.mockScript,
      onEvent: opts.onEvent,
    };

    this.store.createRunDir(runId);
    this.store.writeState(this.state);
    emitRunEvent(this.ctx, runId, { type: "run.started", ts: now, runId, flowId, cwd: opts.cwd });
  }

  private registerNode(node: FlowNode): void {
    const existingIdx = this.flow.nodes.findIndex((n) => n.id === node.id);
    if (existingIdx >= 0) {
      this.flow.nodes[existingIdx] = node;
    } else {
      this.flow.nodes.push(node);
    }

    if (this.lastNodeId && this.lastNodeId !== node.id) {
      const edgeId = `${this.lastNodeId}->${node.id}`;
      if (!this.flow.edges.some((e) => e.id === edgeId)) {
        this.flow.edges.push({ id: edgeId, from: this.lastNodeId, to: node.id, kind: "control" });
        const ts = new Date().toISOString();
        this.state.cursor.edgeFireCounts[edgeId] = (this.state.cursor.edgeFireCounts[edgeId] ?? 0) + 1;
        emitRunEvent(this.ctx, this.state.runId, {
          type: "edge.fired",
          ts,
          runId: this.state.runId,
          edgeId,
          from: this.lastNodeId,
          to: node.id,
        });
      }
    }

    this.state.cursor.nodeVisitCounts[node.id] = (this.state.cursor.nodeVisitCounts[node.id] ?? 0) + 1;
    this.state.cursor.totalStepsExecuted += 1;
    this.state.cursor.executionOrder.push(node.id);
    this.state.currentStep = node.id;
    this.lastNodeId = node.id;
  }

  private syncFlowSnapshot(): void {
    if (this.flow.nodes.length === 0) return;
    const script = formatFlowScript(this.flow);
    this.state.flowScript = script;
    this.store.writeFlowSnapshot(this.state.runId, script);
  }

  async agent(opts: AgentNodeOptions & { id?: string }): Promise<StepRecord> {
    this.seq += 1;
    const id = opts.id ?? `agent_${this.seq}`;
    const node = applyNodeKindDefaults({
      id,
      kind: "agent",
      name: opts.name,
      provider: opts.provider,
      model: opts.model,
      prompt: opts.prompt,
      session_mode: opts.mode ?? "fresh",
      session_from: opts.from,
      access: opts.access,
      readonly: opts.readonly,
      lenses: opts.lenses ?? [],
      inject: opts.inject,
      output_schema: opts.outputSchema,
      timeout_ms: opts.timeoutMs,
      pos: opts.pos,
    });
    this.registerNode(node);
    this.syncFlowSnapshot();
    this.store.writeState(this.state);
    await executeAgentOrProbe(node, this.state, this.ctx);
    this.state.updatedAt = new Date().toISOString();
    this.store.writeState(this.state);
    return this.state.steps[id]!;
  }

  async probe(opts: ProbeNodeOptions & { id?: string }): Promise<StepRecord> {
    this.seq += 1;
    const id = opts.id ?? `probe_${this.seq}`;
    const node = applyNodeKindDefaults({
      id,
      kind: "probe",
      name: opts.name,
      provider: opts.provider,
      model: opts.model,
      prompt: opts.prompt,
      session_mode: opts.mode ?? "resume",
      session_from: opts.from,
      access: opts.access,
      readonly: opts.readonly,
      allow_noop: opts.allowNoop ?? true,
      lenses: opts.lenses ?? [],
      inject: opts.inject,
      output_schema: opts.outputSchema,
      timeout_ms: opts.timeoutMs,
      pos: opts.pos,
    });
    this.registerNode(node);
    this.syncFlowSnapshot();
    this.store.writeState(this.state);
    await executeAgentOrProbe(node, this.state, this.ctx);
    this.state.updatedAt = new Date().toISOString();
    this.store.writeState(this.state);
    return this.state.steps[id]!;
  }

  async synthesize(opts: SynthesizeNodeOptions & { id?: string } = {}): Promise<StepRecord> {
    this.seq += 1;
    const id = opts.id ?? `synthesize_${this.seq}`;
    const node = applyNodeKindDefaults({
      id,
      kind: "synthesize",
      name: opts.name,
      provider: opts.provider,
      model: opts.model,
      from: opts.from ?? this.lastNodeId,
      prompt: opts.prompt,
      access: opts.access,
      readonly: opts.readonly,
      lenses: opts.lenses ?? [],
      inject: opts.inject,
      output_schema: opts.outputSchema ?? "SynthesizeResult",
      timeout_ms: opts.timeoutMs,
      pos: opts.pos,
    });
    this.registerNode(node);
    this.syncFlowSnapshot();
    this.store.writeState(this.state);
    await executeSynthesize(node, this.state, this.ctx);
    this.state.updatedAt = new Date().toISOString();
    this.store.writeState(this.state);
    return this.state.steps[id]!;
  }

  async gate(opts: GateNodeOptions & { id?: string; decision?: GateDecision } = {}): Promise<GateCallResult> {
    this.seq += 1;
    const id = opts.id ?? `gate_${this.seq}`;
    const allowedActions = opts.allowedActions ?? [...DEFAULT_GATE_ACTIONS];
    const node = applyNodeKindDefaults({
      id,
      kind: "gate",
      name: opts.name,
      prompt: opts.prompt,
      review_from: opts.reviewFrom,
      allowed_actions: allowedActions,
      lenses: [],
      pos: opts.pos,
    });
    this.registerNode(node);
    this.syncFlowSnapshot();

    const now = new Date().toISOString();
    const iter = this.state.cursor.nodeVisitCounts[id] ?? 1;
    const reviewStep = opts.reviewFrom ? this.state.steps[opts.reviewFrom] : undefined;
    const pendingGate: PendingGate = {
      stepId: id,
      prompt: opts.prompt,
      reviewFrom: opts.reviewFrom,
      review: reviewStep?.data as SynthesizeResult | undefined,
      allowedActions,
      iteration: iter,
      requestedAt: now,
    };

    this.state.status = "WAITING_HUMAN";
    this.state.pendingGate = pendingGate;
    this.state.steps[id] = {
      id,
      type: "gate",
      status: "WAITING_HUMAN",
      iteration: iter,
      startedAt: now,
    };
    this.state.updatedAt = now;
    this.store.writeState(this.state);
    emitRunEvent(this.ctx, this.state.runId, {
      type: "gate.waiting",
      ts: now,
      runId: this.state.runId,
      stepId: id,
      iteration: iter,
      pendingGate,
    });

    const rawDecision = opts.decision ?? (this.opts.onGate ? await this.opts.onGate(pendingGate) : undefined);
    if (!rawDecision) {
      return { status: "WAITING_HUMAN", pendingGate };
    }

    const decision = GateDecisionSchema.parse(rawDecision);
    const resolvedAt = new Date().toISOString();
    this.state.steps[id] = {
      id,
      type: "gate",
      status: "COMPLETED",
      iteration: iter,
      action: decision.action,
      decision,
      data: decision,
      startedAt: now,
      completedAt: resolvedAt,
      durationMs: Math.max(0, Date.parse(resolvedAt) - Date.parse(now)),
    };
    this.state.pendingGate = undefined;
    this.state.status = decision.action === "abort" ? "ABORTED" : "RUNNING";
    this.state.updatedAt = resolvedAt;
    this.store.writeState(this.state);
    emitRunEvent(this.ctx, this.state.runId, {
      type: "gate.resolved",
      ts: resolvedAt,
      runId: this.state.runId,
      stepId: id,
      decision,
    });
    if (decision.action === "abort") {
      emitRunEvent(this.ctx, this.state.runId, {
        type: "run.aborted",
        ts: resolvedAt,
        runId: this.state.runId,
        stepId: id,
      });
    }
    return { status: "RESOLVED", decision };
  }

  finish(): RunState {
    if (this.state.status !== "ABORTED" && this.state.status !== "WAITING_HUMAN") {
      const now = new Date().toISOString();
      this.state.status = "COMPLETED";
      this.state.currentStep = undefined;
      this.state.updatedAt = now;
      this.syncFlowSnapshot();
      this.store.writeState(this.state);
      emitRunEvent(this.ctx, this.state.runId, {
        type: "run.completed",
        ts: now,
        runId: this.state.runId,
        status: "COMPLETED",
      });
    }
    return this.state;
  }

  getState(): RunState {
    return this.state;
  }

  toFlowScript(): string {
    return this.flow.nodes.length > 0 ? formatFlowScript(this.flow) : "";
  }
}

export function createSimpleFlow(opts: SimpleFlowClientOptions): SimpleFlowClient {
  return new SimpleFlowClient(opts);
}
