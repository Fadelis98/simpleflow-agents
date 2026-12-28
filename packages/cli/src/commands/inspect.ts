import { existsSync } from "node:fs";
import {
  compactPendingGate,
  extractSynthesisSummary,
  readNormalizedStepStreamTail,
  resolveTargetRunId,
  RunStore,
  type CliEnvelope,
  type StepRecord,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { resolveRunStoreForCommand } from "./run-resolve.js";
import { buildRunEnvelope } from "./run.js";

function previewText(text: string | undefined, maxChars = 300): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…`;
}

function resolveStepArtifactPath(store: RunStore, runId: string, rec: StepRecord): string | undefined {
  const candidate = store.stepOutputPath(runId, `${rec.id}-iter${rec.iteration ?? 1}`);
  return existsSync(candidate) ? candidate : undefined;
}

export function handleInspect(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const latest = getBoolFlag(parsed.flags, "latest");
  const positionalRunId = parsed.positionals[0];
  const flagRunId = getStringFlag(parsed.flags, "run");
  if (positionalRunId && flagRunId) {
    throw new Error("Specify run ID either as '<run_id>' or via '--run <run_id>', not both.");
  }
  const explicitRunId = positionalRunId ?? flagRunId;
  if (explicitRunId && latest) {
    throw new Error("Specify either '<run_id>' or '--latest', not both.");
  }
  if (!explicitRunId && !latest) {
    throw new Error(
      "Missing <run_id> argument. Usage: simpleflow inspect (<run_id> | --latest) [--summary | --step <id> [--stream-tail <N>]] [--compact-gate] [--events]"
    );
  }
  const includeEvents = getBoolFlag(parsed.flags, "events");
  const summaryMode = getBoolFlag(parsed.flags, "summary");
  const compactGate = getBoolFlag(parsed.flags, "compact-gate");
  const stepId = getStringFlag(parsed.flags, "step");
  const streamTailRaw = getStringFlag(parsed.flags, "stream-tail");

  if (summaryMode && stepId) {
    throw new Error("Specify either '--summary' or '--step <id>', not both.");
  }
  let streamTailLimit: number | undefined;
  if (streamTailRaw !== undefined) {
    if (!stepId) {
      throw new Error("'--stream-tail <N>' requires '--step <id>'.");
    }
    const parsedNum = Number.parseInt(streamTailRaw, 10);
    if (!Number.isFinite(parsedNum) || parsedNum < 1 || parsedNum > 200) {
      throw new Error(`Invalid '--stream-tail' value '${streamTailRaw}'. Expected an integer between 1 and 200.`);
    }
    streamTailLimit = parsedNum;
  }

  const { store } = resolveRunStoreForCommand(parsed, explicitRunId);
  const runId = resolveTargetRunId(store, explicitRunId);
  const state = store.loadState(runId);
  const events = includeEvents ? store.loadEvents(runId) : undefined;
  const gateField = compactGate ? compactPendingGate(state.pendingGate) : state.pendingGate;

  if (stepId) {
    const rec = state.steps[stepId];
    if (!rec) {
      const available = Object.keys(state.steps).join(", ");
      throw new Error(`Step '${stepId}' not found in run '${runId}'. Available: [${available}].`);
    }
    const artifactPath = resolveStepArtifactPath(store, runId, rec);
    const streamTail =
      streamTailLimit !== undefined
        ? readNormalizedStepStreamTail(store, runId, stepId, streamTailLimit)
        : undefined;
    return {
      exitCode: 0,
      envelope: {
        ok: true,
        runId: state.runId,
        status: state.status,
        currentStep: state.currentStep,
        pendingGate: gateField,
        data: {
          step: rec,
          artifactPath,
          ...(streamTail ? { streamTail } : {}),
          ...(events ? { events } : {}),
        },
      },
      humanText: `[SIMPLEFLOW][INSPECT][STEP] runId=${state.runId} step=${rec.id} status=${rec.status}${streamTail ? ` tail=${streamTail.entries.length}/${streamTail.totalEntries}` : ""}${artifactPath ? ` artifact=${artifactPath}` : ""}`,
    };
  }

  if (summaryMode) {
    const steps = Object.values(state.steps).map((rec) => {
      const synth = extractSynthesisSummary(rec);
      return {
        id: rec.id,
        type: rec.type,
        status: rec.status,
        iteration: rec.iteration,
        provider: rec.provider,
        model: rec.model,
        lenses: rec.lenses,
        sessionMode: rec.sessionMode,
        durationMs: rec.durationMs,
        action: rec.action,
        ...(synth
          ? {
              verdict: synth.verdict,
              summary: synth.summary,
              actionableCount: synth.actionableCount,
              tradeoffCount: synth.tradeoffCount,
              scopeRiskCount: synth.scopeRiskCount,
            }
          : {}),
        outputChars: rec.outputText?.length ?? 0,
        outputPreview: previewText(rec.outputText, 300),
        artifactPath: rec.artifactPath ?? resolveStepArtifactPath(store, runId, rec),
        ...((rec.type === "synthesize" || rec.type === "check") && rec.data !== undefined ? { data: rec.data } : {}),
        ...(rec.type === "check" && rec.exitCode !== undefined ? { exitCode: rec.exitCode } : {}),
        ...(rec.type === "check" && rec.ok !== undefined ? { ok: rec.ok } : {}),
        error: rec.error,
      };
    });
    const latestSynthesis = [...Object.values(state.steps)]
      .reverse()
      .map((rec) => extractSynthesisSummary(rec))
      .find((s): s is NonNullable<typeof s> => Boolean(s));
    const summaryLines = [
      `[SIMPLEFLOW][INSPECT][SUMMARY] runId=${state.runId} status=${state.status} steps=${steps.length}${state.pendingGate ? ` gate=${state.pendingGate.stepId}` : ""}`,
      ...steps.map((s) => {
        const extra = s.verdict
          ? ` verdict=${s.verdict} (actionable=${s.actionableCount}, tradeoffs=${s.tradeoffCount}, scopeRisks=${s.scopeRiskCount})`
          : s.error
            ? ` error="${s.error}"`
            : "";
        return `  - ${s.id}#${s.iteration ?? 1} [${s.type}/${s.status}${s.provider ? ` ${s.provider}` : ""}]${extra}`;
      }),
      ...(latestSynthesis ? [`  latestSynthesis[${latestSynthesis.stepId}]: ${latestSynthesis.summary}`] : []),
      ...(state.error ? [`  error: ${state.error}`] : []),
    ];
    return {
      exitCode: 0,
      envelope: {
        ok: true,
        runId: state.runId,
        status: state.status,
        currentStep: state.currentStep,
        pendingGate: gateField,
        error: state.error,
        data: {
          flowId: state.flowId,
          flowName: state.flowName,
          cwd: state.cwd,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          executionOrder: state.cursor.executionOrder,
          ...(latestSynthesis ? { latestSynthesis } : {}),
          steps,
          ...(events ? { events } : {}),
        },
      },
      humanText: summaryLines.join("\n"),
    };
  }

  const envelope = buildRunEnvelope(state);
  if (compactGate) envelope.pendingGate = gateField;
  envelope.data = includeEvents ? { state, events } : { state };

  return {
    exitCode: 0,
    envelope,
    humanText: `[SIMPLEFLOW][INSPECT] runId=${state.runId} status=${state.status} steps=${Object.keys(state.steps).length}${events ? ` events=${events.length}` : ""}`,
  };
}
