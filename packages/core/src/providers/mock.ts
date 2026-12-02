import { readFileSync } from "node:fs";
import type { CliProviderConfig, SynthesizeResult } from "../contracts/index.js";
import { emitAssistantStream, extractJsonFromText } from "./base.js";
import type {
  DriverCapabilities,
  DriverInvokeRequest,
  DriverInvokeResult,
  MockStepBehavior,
  ProviderDriver,
} from "./types.js";

function loadEnvMockScript(): Record<string, MockStepBehavior> | undefined {
  const raw = process.env.SIMPLEFLOW_MOCK_SCRIPT;
  if (!raw) return undefined;
  try {
    if (raw.trim().startsWith("{")) {
      return JSON.parse(raw) as Record<string, MockStepBehavior>;
    }
    return JSON.parse(readFileSync(raw, "utf8")) as Record<string, MockStepBehavior>;
  } catch {
    return undefined;
  }
}

function buildDefaultSynthesizeResult(req: DriverInvokeRequest): SynthesizeResult {
  const iter = req.iteration ?? 1;
  if (iter >= 2) {
    return {
      verdict: "PASS",
      summary: `Iteration ${iter}: previous actionable items and tradeoff guidance have been addressed cleanly.`,
      actionable: [],
      tradeoffs: [],
      scopeRisks: [],
      noopNotes: ["Module boundaries, error handling, and test coverage require no further changes."],
    };
  }
  return {
    verdict: "NEEDS_HUMAN_TRADEOFF",
    summary: `Iteration ${iter}: implementation works; reviewers surfaced 1 actionable fix and 1 architectural tradeoff.`,
    actionable: [
      {
        id: "F1",
        bucket: "actionable",
        severity: "suggestion",
        title: "Tighten input schema validation at boundary",
        detail: "Validate caller payloads once at the public entrypoint instead of repeating defensive checks downstream.",
        sources: ["review_architecture", "review_health"],
      },
    ],
    tradeoffs: [
      {
        id: "T1",
        bucket: "tradeoff",
        severity: "suggestion",
        title: "Eager in-memory cache vs stateless per-call read",
        detail: "Caching reduces disk reads but introduces invalidation complexity; keep stateless for v1 unless latency demands it.",
        sources: ["review_architecture"],
        conflictSummary: "Architecture lens prefers stateless simplicity; performance note favors caching.",
      },
    ],
    scopeRisks: [
      {
        id: "S1",
        bucket: "scope_risk",
        severity: "nit",
        title: "Avoid adding extra config flags outside active slice",
        detail: "Keep configuration surface minimal until real workloads require tuning.",
        sources: ["review_health"],
      },
    ],
    noopNotes: ["Core control flow structure is already concise and needs no refactoring."],
  };
}

export class MockCliDriver implements ProviderDriver {
  readonly kind = "mock";
  readonly capabilities: DriverCapabilities;
  private counter = 0;

  constructor(
    readonly id: string = "mock",
    private readonly config?: Partial<CliProviderConfig>
  ) {
    this.capabilities = {
      tier: "cli",
      supportsResume: true,
      supportsFork: !config?.simulateForkDegrade,
      supportsStreaming: true,
      supportedAccess: ["none", "readonly", "write"],
    };
  }

  async invoke(req: DriverInvokeRequest): Promise<DriverInvokeResult> {
    const start = Date.now();
    this.counter += 1;

    const script = req.mockScript ?? loadEnvMockScript();
    const iter = req.iteration ?? 1;
    const keys = [
      req.branchId ? `${req.stepId}.${req.branchId}@${iter}` : "",
      req.branchId ? `${req.stepId}.${req.branchId}` : "",
      `${req.stepId}@${iter}`,
      req.stepId,
    ].filter(Boolean);

    let scripted: MockStepBehavior | undefined;
    if (script) {
      for (const k of keys) {
        if (script[k]) {
          scripted = script[k];
          break;
        }
      }
    }

    const sessionId =
      req.sessionMode === "resume" && req.sessionId
        ? req.sessionId
        : `mock-${req.providerId}-${req.stepId}-i${iter}-${this.counter}`;

    req.onSessionId?.(sessionId);

    if (scripted?.error) {
      throw new Error(scripted.error);
    }

    const degradedFromFork =
      req.sessionMode === "fork" &&
      Boolean(this.config?.simulateForkDegrade || scripted?.degradeFork || !this.capabilities.supportsFork);

    let text = scripted?.text;
    let data = scripted?.data;
    let noop = scripted?.noop;

    if (text === undefined) {
      if (req.stepType === "synthesize" || req.outputSchema === "SynthesizeResult") {
        const synth = (data as SynthesizeResult | undefined) ?? buildDefaultSynthesizeResult(req);
        data = synth;
        text = JSON.stringify(synth, null, 2);
      } else if (req.stepType === "probe") {
        if (req.allowNoop !== false && !req.prompt.includes("[FORCE_FINDING]")) {
          noop = true;
          text = `NO_OP: Reviewed step ${req.stepId} (${req.sessionMode}); current design is sound without extra patches.`;
        } else {
          noop = false;
          text = `PROBE_FINDING: Consider simplifying handoff interface in ${req.stepId}.`;
        }
      } else if (req.outputSchema === "JsonObject") {
        const obj = (data as Record<string, unknown> | undefined) ?? {
          summary: `Mock JSON output for ${req.stepId}`,
          items: ["unit-a", "unit-b"],
        };
        data = obj;
        text = JSON.stringify(obj, null, 2);
      } else {
        text = `[mock:${req.providerId}] Completed ${req.stepId}${req.branchId ? `/${req.branchId}` : ""} (mode=${req.sessionMode}${degradedFromFork ? ", degraded-from-fork" : ""}, iter=${iter}).`;
      }
    }

    if (noop === undefined && req.stepType === "probe") {
      noop = text.trimStart().startsWith("NO_OP");
    }

    if (data === undefined && req.outputSchema) {
      data = extractJsonFromText(text);
    }

    emitAssistantStream(req.onStream, text);

    return {
      providerId: req.providerId,
      text,
      data,
      sessionId,
      degradedFromFork: degradedFromFork || undefined,
      noop,
      durationMs: Math.max(1, Date.now() - start),
      rawEvents: [{ type: "mock.completed", sessionId, degradedFromFork }],
    };
  }
}
