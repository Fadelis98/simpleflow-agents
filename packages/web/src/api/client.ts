import type {
  Flow,
  GateDecision,
  Lens,
  RunEvent,
  RunState,
  SimpleFlowConfig,
  StepOverride,
  WorkspaceRecord,
} from "@simpleflow/core/contracts";

export type AggregatedRunState = RunState & { workspaceId?: string; runsDir?: string };

function withQuery(path: string, params?: Record<string, string | undefined>): string {
  if (!params) return path;
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) search.set(k, v);
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

export interface ProviderInfo {
  id: string;
  kind: string;
  capabilities: {
    tier: "cli" | "api";
    supportsResume: boolean;
    supportsFork: boolean;
    supportsStreaming: boolean;
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: (T & { ok?: boolean; error?: string }) | undefined;
  if (text.trim()) {
    try {
      body = JSON.parse(text) as T & { ok?: boolean; error?: string };
    } catch {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      throw new Error(`Invalid JSON response from ${url}`);
    }
  }
  if (!res.ok) {
    throw new Error(body?.error ?? `HTTP ${res.status}`);
  }
  return (body ?? {}) as T;
}

export async function fetchHealth(workspaceId?: string): Promise<{ cwd: string; workspaceId?: string; providers: ProviderInfo[] }> {
  return requestJson(withQuery("/api/health", { workspaceId }));
}

export async function fetchWorkspaces(): Promise<{
  defaultWorkspaceId: string;
  workspaces: WorkspaceRecord[];
  warnings?: string[];
}> {
  return requestJson("/api/workspaces");
}

export async function registerWorkspaceApi(path: string, name?: string): Promise<WorkspaceRecord> {
  const res = await requestJson<{ workspace: WorkspaceRecord }>("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ path, name }),
  });
  return res.workspace;
}

export async function fetchFlows(workspaceId?: string): Promise<Flow[]> {
  const res = await requestJson<{ flows: Flow[] }>(withQuery("/api/flows", { workspaceId }));
  return res.flows;
}

export async function saveFlow(
  payload: { script?: string; flow?: Flow },
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<{ flow: Flow; rawScript: string }> {
  return requestJson(withQuery("/api/flows", opts), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateFlow(
  id: string,
  payload: { script?: string; flow?: Flow },
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<{ flow: Flow; rawScript: string }> {
  return requestJson(withQuery(`/api/flows/${encodeURIComponent(id)}`, opts), {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function deleteFlow(
  id: string,
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<void> {
  await requestJson(withQuery(`/api/flows/${encodeURIComponent(id)}`, opts), { method: "DELETE" });
}

export async function exportFlowScript(
  payload: {
    flowRef?: string;
    script?: string;
    bundleLenses?: boolean;
  },
  workspaceId?: string
): Promise<{ flowId: string; script: string }> {
  return requestJson(withQuery("/api/flows/export", { workspaceId }), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchLenses(workspaceId?: string): Promise<Lens[]> {
  const res = await requestJson<{ lenses: Lens[] }>(withQuery("/api/lenses", { workspaceId }));
  return res.lenses;
}

export async function saveLens(
  lens: Omit<Lens, "source" | "filePath">,
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<Lens> {
  const res = await requestJson<{ lens: Lens }>(withQuery("/api/lenses", opts), {
    method: "POST",
    body: JSON.stringify(lens),
  });
  return res.lens;
}

export async function updateLens(
  id: string,
  lens: Omit<Lens, "source" | "filePath">,
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<Lens> {
  const res = await requestJson<{ lens: Lens }>(withQuery(`/api/lenses/${encodeURIComponent(id)}`, opts), {
    method: "PUT",
    body: JSON.stringify({ ...lens, id }),
  });
  return res.lens;
}

export async function deleteLens(
  id: string,
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<void> {
  await requestJson(withQuery(`/api/lenses/${encodeURIComponent(id)}`, opts), { method: "DELETE" });
}

export async function fetchConfig(
  workspaceId?: string
): Promise<{ config: SimpleFlowConfig; providers: ProviderInfo[] }> {
  return requestJson(withQuery("/api/config", { workspaceId }));
}

export async function updateConfig(
  config: SimpleFlowConfig,
  opts?: { workspaceId?: string; scope?: "project" | "global" }
): Promise<{ config: SimpleFlowConfig; providers: ProviderInfo[] }> {
  return requestJson(withQuery("/api/config", opts), {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export async function fetchRunsDetailed(opts?: {
  scope?: "all" | "workspace";
  workspaceId?: string;
}): Promise<{ runs: AggregatedRunState[]; warnings: string[] }> {
  const res = await requestJson<{ runs: AggregatedRunState[]; warnings?: string[] }>(withQuery("/api/runs", opts));
  return { runs: res.runs, warnings: res.warnings ?? [] };
}

export async function fetchRuns(opts?: {
  scope?: "all" | "workspace";
  workspaceId?: string;
}): Promise<AggregatedRunState[]> {
  return (await fetchRunsDetailed(opts)).runs;
}

export async function fetchRunDetail(
  runId: string,
  workspaceId?: string
): Promise<{ state: RunState; events: RunEvent[]; nextEventOffset?: number; flow?: Flow; rawScript?: string }> {
  return requestJson(withQuery(`/api/runs/${encodeURIComponent(runId)}`, { workspaceId }));
}

export async function startFlowRun(payload: {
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
}): Promise<{ runId: string }> {
  return requestJson("/api/runs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function submitGateDecision(runId: string, decision: GateDecision): Promise<void> {
  await requestJson(`/api/runs/${encodeURIComponent(runId)}/gate`, {
    method: "POST",
    body: JSON.stringify(decision),
  });
}

export async function forkRunFromStep(
  runId: string,
  fromStepId: string
): Promise<{ runId: string }> {
  return requestJson(`/api/runs/${encodeURIComponent(runId)}/fork`, {
    method: "POST",
    body: JSON.stringify({ fromStepId }),
  });
}

export function subscribeRunStream(
  runId: string,
  onEvent: (event: RunEvent, eventOffset?: number) => void,
  onError?: () => void
): () => void {
  const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`);
  const types: Array<RunEvent["type"]> = [
    "run.started",
    "run.retried",
    "step.started",
    "step.stream",
    "step.completed",
    "step.failed",
    "step.skipped",
    "edge.fired",
    "gate.waiting",
    "gate.resolved",
    "lens.saved",
    "run.completed",
    "run.failed",
    "run.aborted",
  ];

  for (const type of types) {
    source.addEventListener(type, (evt) => {
      try {
        const msg = evt as MessageEvent<string>;
        const parsed = JSON.parse(msg.data) as RunEvent;
        const offset = msg.lastEventId ? Number.parseInt(msg.lastEventId, 10) : undefined;
        onEvent(parsed, Number.isFinite(offset) ? offset : undefined);
      } catch {
        // Ignore malformed SSE payload
      }
    });
  }

  source.onerror = () => {
    onError?.();
  };

  return () => source.close();
}
