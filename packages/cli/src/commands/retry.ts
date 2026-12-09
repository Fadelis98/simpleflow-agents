import { SimpleFlowRunner, type CliEnvelope, type RetryMode, type RunState } from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { resolveRunStoreForCommand } from "./run-resolve.js";
import { createStderrProgressReporter, resolveProgressMode } from "../progress.js";
import { buildRunEnvelope, mapRunExitCode } from "./run.js";

function parseOptionalNonNegInt(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num < 0 || String(num) !== raw.trim()) {
    throw new Error(`Invalid '${flagName}' value '${raw}'. Expected a non-negative integer (milliseconds; 0 disables).`);
  }
  return num;
}

export async function handleRetry(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const runId = parsed.positionals[0];
  if (!runId) {
    throw new Error(
      "Missing <run_id> argument. Usage: simpleflow retry <run_id> [--mode resume|fresh] [--step <id1,id2>] [--timeout <ms>] [--idle-timeout <ms>] [--dry-run]"
    );
  }

  const { cwd: resolvedCwd, store } = resolveRunStoreForCommand(parsed, runId);
  const modeRaw = getStringFlag(parsed.flags, "mode") ?? "resume";
  if (modeRaw !== "resume" && modeRaw !== "fresh") {
    throw new Error(`Invalid '--mode' value '${modeRaw}'. Expected 'resume' or 'fresh'.`);
  }
  const mode: RetryMode = modeRaw;
  const timeoutMs = parseOptionalNonNegInt(getStringFlag(parsed.flags, "timeout"), "--timeout");
  const idleTimeoutMs = parseOptionalNonNegInt(getStringFlag(parsed.flags, "idle-timeout"), "--idle-timeout");

  const stepRaw = getStringFlag(parsed.flags, "step");
  const stepIds = stepRaw
    ? stepRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const progressMode = resolveProgressMode(parsed.flags);

  const runner = new SimpleFlowRunner(resolvedCwd, { runsDir: store.runsDir });
  if (dryRun) {
    const plan = runner.planRetry(runId, { mode, stepIds });
    return {
      exitCode: 0,
      envelope: {
        ok: true,
        runId,
        data: {
          dryRun: true,
          requestedMode: plan.requestedMode,
          reusedNodeIds: plan.reusedNodeIds,
          retryNodes: plan.retryNodes.map((n) => ({
            id: n.node.id,
            provider: n.providerId,
            effectiveMode: n.effectiveMode,
            sessionId: n.sessionId,
            fallbackReason: n.fallbackReason,
          })),
        },
      },
      humanText: `[SIMPLEFLOW][DRY-RUN] Would retry runId=${runId} mode=${plan.requestedMode} retry=[${plan.retryNodes.map((n) => `${n.node.id}:${n.effectiveMode}`).join(", ")}] reuse=[${plan.reusedNodeIds.join(", ")}]`,
    };
  }

  const progress = createStderrProgressReporter({
    mode: progressMode,
    runDirResolver: (id) => store.runDir(id),
  });
  let state: RunState;
  try {
    state = await runner.retryRun(runId, {
      mode,
      stepIds,
      timeoutMs,
      idleTimeoutMs,
      onEvent: progress,
    });
  } finally {
    progress.stop();
  }
  return {
    exitCode: mapRunExitCode(state.status),
    envelope: buildRunEnvelope(state),
    humanText: `[SIMPLEFLOW][${state.status}] runId=${state.runId}${state.pendingGate ? ` gate=${state.pendingGate.stepId}` : ""}`,
  };
}
