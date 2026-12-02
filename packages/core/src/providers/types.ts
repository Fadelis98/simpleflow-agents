import type { NodeAccess, OutputSchemaRef, SessionMode } from "../contracts/index.js";

export interface DriverCapabilities {
  tier: "cli" | "api";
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
  noop?: boolean;
  error?: string;
  degradeFork?: boolean;
}

export interface DriverInvokeRequest {
  providerId: string;
  cwd: string;
  stepId: string;
  stepType: string;
  branchId?: string;
  iteration?: number;
  prompt: string;
  systemPrompt?: string;
  sessionMode: SessionMode;
  sessionId?: string;
  resumeSummary?: string;
  access?: NodeAccess;
  readonly?: boolean;
  allowNoop?: boolean;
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
  noop?: boolean;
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
