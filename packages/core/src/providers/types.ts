import type { FlowNodeKind, NodeAccess, OutputSchemaRef, SessionMode } from "../contracts/index.js";

export interface DriverCapabilities {
  tier: "cli";
  supportsResume: boolean;
  supportsFork: boolean;
  supportsStreaming: boolean;
  supportedAccess?: NodeAccess[];
}

export interface StreamChunk {
  stream: "stdout" | "stderr" | "assistant";
  chunk: string;
}

export interface MockStepBehavior {
  text?: string;
  data?: unknown;
  error?: string;
  degradeFork?: boolean;
}

export interface DriverInvokeRequest {
  providerId: string;
  cwd: string;
  stepId: string;
  stepType: FlowNodeKind;
  branchId?: string;
  iteration?: number;
  prompt: string;
  systemPrompt?: string;
  sessionMode: SessionMode;
  sessionId?: string;
  resumeSummary?: string;
  access?: NodeAccess;
  readonly?: boolean;
  model?: string;
  outputSchema?: OutputSchemaRef;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  mockScript?: Record<string, MockStepBehavior>;
  onStream?: (chunk: StreamChunk) => void;
  onSessionId?: (sessionId: string) => void;
}

export interface DriverInvokeResult {
  providerId: string;
  text: string;
  data?: unknown;
  sessionId?: string;
  degradedFromFork?: boolean;
  durationMs: number;
  rawEvents?: unknown[];
}

export interface ProviderDriver {
  readonly id: string;
  readonly kind: string;
  readonly capabilities: DriverCapabilities;
  validateAccess?(access: NodeAccess): void;
  invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult>;
}
