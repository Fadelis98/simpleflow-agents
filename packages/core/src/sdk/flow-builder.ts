import {
  applyNodeKindDefaults,
  FlowSchema,
  type Flow,
  type FlowEdge,
  type FlowNode,
  type FlowNodePosition,
  type GateAction,
  type InlineLens,
  type NodeAccess,
  type OutputSchemaRef,
  type RunState,
  type SessionMode,
} from "../contracts/index.js";
import { formatFlowScript } from "../dsl/index.js";
import { SimpleFlowRunner, type StartRunOptions } from "../engine/index.js";

export interface AgentNodeOptions {
  name?: string;
  provider?: string;
  model?: string;
  prompt: string;
  mode?: SessionMode;
  from?: string | string[];
  access?: NodeAccess;
  readonly?: boolean;
  lenses?: string[];
  inject?: string;
  outputSchema?: OutputSchemaRef;
  timeoutMs?: number;
  pos?: FlowNodePosition;
}

export interface ProbeNodeOptions {
  name?: string;
  provider?: string;
  model?: string;
  prompt: string;
  mode?: SessionMode;
  from?: string | string[];
  access?: NodeAccess;
  readonly?: boolean;
  allowNoop?: boolean;
  lenses?: string[];
  inject?: string;
  outputSchema?: OutputSchemaRef;
  timeoutMs?: number;
  pos?: FlowNodePosition;
}

export interface SynthesizeNodeOptions {
  name?: string;
  provider?: string;
  model?: string;
  from?: string | string[];
  prompt?: string;
  access?: NodeAccess;
  readonly?: boolean;
  lenses?: string[];
  inject?: string;
  outputSchema?: OutputSchemaRef;
  timeoutMs?: number;
  pos?: FlowNodePosition;
}

export interface GateNodeOptions {
  name?: string;
  prompt?: string;
  reviewFrom?: string;
  allowedActions?: GateAction[];
  pos?: FlowNodePosition;
}

export interface EdgeOptions {
  when?: string;
  max?: number;
  label?: string;
}

export class FlowBuilder {
  private description = "";
  private flowVersion = "1";
  private defaultCodingProvider?: string;
  private defaultDecisionProvider?: string;
  private flowMaxSteps = 50;
  private flowConcurrency = 4;
  private flowLenses: string[] = [];
  private inlineLensList: InlineLens[] = [];
  private nodeList: FlowNode[] = [];
  private edgeList: FlowEdge[] = [];
  private edgePairCounts = new Map<string, number>();

  constructor(
    private readonly id: string,
    private readonly flowName?: string
  ) {}

  desc(description: string): this {
    this.description = description;
    return this;
  }

  version(version: string): this {
    this.flowVersion = version;
    return this;
  }

  codingProvider(provider: string): this {
    this.defaultCodingProvider = provider;
    return this;
  }

  decisionProvider(provider: string): this {
    this.defaultDecisionProvider = provider;
    return this;
  }

  lenses(...lensIds: Array<string | string[]>): this {
    for (const item of lensIds) {
      if (Array.isArray(item)) {
        this.flowLenses.push(...item);
      } else {
        this.flowLenses.push(item);
      }
    }
    return this;
  }

  maxSteps(limit: number): this {
    this.flowMaxSteps = limit;
    return this;
  }

  concurrency(limit: number): this {
    this.flowConcurrency = limit;
    return this;
  }

  inlineLens(lens: InlineLens): this {
    this.inlineLensList.push(lens);
    return this;
  }

  agent(id: string, opts: AgentNodeOptions): this {
    this.nodeList.push(
      applyNodeKindDefaults({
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
      })
    );
    return this;
  }

  probe(id: string, opts: ProbeNodeOptions): this {
    this.nodeList.push(
      applyNodeKindDefaults({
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
      })
    );
    return this;
  }

  synthesize(id: string, opts: SynthesizeNodeOptions = {}): this {
    this.nodeList.push(
      applyNodeKindDefaults({
        id,
        kind: "synthesize",
        name: opts.name,
        provider: opts.provider,
        model: opts.model,
        from: opts.from,
        prompt: opts.prompt,
        access: opts.access,
        readonly: opts.readonly,
        lenses: opts.lenses ?? [],
        inject: opts.inject,
        output_schema: opts.outputSchema ?? "SynthesizeResult",
        timeout_ms: opts.timeoutMs,
        pos: opts.pos,
      })
    );
    return this;
  }

  gate(id: string, opts: GateNodeOptions = {}): this {
    this.nodeList.push(
      applyNodeKindDefaults({
        id,
        kind: "gate",
        name: opts.name,
        prompt: opts.prompt,
        review_from: opts.reviewFrom,
        allowed_actions: opts.allowedActions,
        lenses: [],
        pos: opts.pos,
      })
    );
    return this;
  }

  edge(from: string | string[], to: string | string[], opts: EdgeOptions = {}): this {
    const sources = Array.isArray(from) ? from : [from];
    const targets = Array.isArray(to) ? to : [to];
    for (const s of sources) {
      for (const t of targets) {
        const baseId = `${s}->${t}`;
        const count = (this.edgePairCounts.get(baseId) ?? 0) + 1;
        this.edgePairCounts.set(baseId, count);
        this.edgeList.push({
          id: count === 1 ? baseId : `${baseId}#${count}`,
          from: s,
          to: t,
          kind: "control",
          ...(opts.when !== undefined ? { when: opts.when } : {}),
          ...(opts.max !== undefined ? { max: opts.max } : {}),
          ...(opts.label !== undefined ? { label: opts.label } : {}),
        });
      }
    }
    return this;
  }

  context(from: string | string[], to: string | string[], opts: { label?: string } = {}): this {
    const sources = Array.isArray(from) ? from : [from];
    const targets = Array.isArray(to) ? to : [to];
    for (const s of sources) {
      for (const t of targets) {
        const baseId = `${s}~>${t}`;
        const count = (this.edgePairCounts.get(baseId) ?? 0) + 1;
        this.edgePairCounts.set(baseId, count);
        this.edgeList.push({
          id: count === 1 ? baseId : `${baseId}#${count}`,
          from: s,
          to: t,
          kind: "context",
          ...(opts.label !== undefined ? { label: opts.label } : {}),
        });
      }
    }
    return this;
  }

  build(): Flow {
    const base = FlowSchema.parse({
      id: this.id,
      name: this.flowName ?? this.id,
      description: this.description,
      version: this.flowVersion,
      default_coding_provider: this.defaultCodingProvider,
      default_decision_provider: this.defaultDecisionProvider,
      max_steps: this.flowMaxSteps,
      concurrency: this.flowConcurrency,
      lenses: this.flowLenses,
      inlineLenses: this.inlineLensList,
      nodes: this.nodeList,
      edges: this.edgeList,
      source: "inline",
    });
    return {
      ...base,
      rawScript: formatFlowScript(base),
    };
  }

  toScript(): string {
    return formatFlowScript(this.build());
  }

  async run(opts: Omit<StartRunOptions, "flow" | "flowRef" | "script">): Promise<RunState> {
    const built = this.build();
    const runner = new SimpleFlowRunner(opts.cwd, {
      presetsDir: opts.presetsDir,
    });
    return runner.startRun({ ...opts, flow: built });
  }
}

export function flow(id: string, name?: string): FlowBuilder {
  return new FlowBuilder(id, name);
}
