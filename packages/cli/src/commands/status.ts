import { resolve } from "node:path";
import {
  buildLiveRunStatus,
  resolveTargetRunId,
  RunStore,
  type CliEnvelope,
} from "@simpleflow/core";
import { getStringFlag, type ParsedArgs } from "../args.js";
import { resolveRunStoreForCommand } from "./run-resolve.js";

export function handleStatus(parsed: ParsedArgs): {
  exitCode: number;
  envelope: CliEnvelope;
  humanText: string;
} {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const recentRaw = getStringFlag(parsed.flags, "recent");
  let recentLimit = 5;
  if (recentRaw !== undefined) {
    const num = Number.parseInt(recentRaw, 10);
    if (!Number.isFinite(num) || num < 1 || num > 20) {
      throw new Error(`Invalid '--recent' value '${recentRaw}'. Expected an integer between 1 and 20.`);
    }
    recentLimit = num;
  }

  const { store } = resolveRunStoreForCommand(parsed, parsed.positionals[0]);
  const runId = resolveTargetRunId(store, parsed.positionals[0]);
  const live = buildLiveRunStatus(store, runId, { recentLimit });

  const runningSummary = live.runningSteps
    .map((s) => {
      const elapsedSec = Math.round(s.elapsedMs / 1000);
      const idleSec = Math.round(s.idleMs / 1000);
      const last = s.lastAction ? `, last="${s.lastAction.label}"` : "";
      return `${s.id}(${elapsedSec}s, idle=${idleSec}s${last})`;
    })
    .join(", ");

  const synthLine = live.latestSynthesis
    ? `  synth[${live.latestSynthesis.stepId}#${live.latestSynthesis.iteration ?? 1}]: verdict=${live.latestSynthesis.verdict} (actionable=${live.latestSynthesis.actionableCount}, tradeoffs=${live.latestSynthesis.tradeoffCount}, scopeRisks=${live.latestSynthesis.scopeRiskCount}) — ${live.latestSynthesis.summary}`
    : undefined;
  const errorLine = live.error ? `  error: ${live.error}` : undefined;

  const headerLine = [
    `[SIMPLEFLOW][STATUS] runId=${live.runId} status=${live.status}`,
    `elapsed=${Math.round(live.elapsedMs / 1000)}s`,
    `steps=${live.counts.completed}/${live.counts.total} (running=${live.counts.running}, failed=${live.counts.failed})`,
    runningSummary ? `running=[${runningSummary}]` : undefined,
    live.pendingGate ? `gate=${live.pendingGate.stepId}` : undefined,
    `next=${live.nextActionHint}`,
  ]
    .filter(Boolean)
    .join(" ");

  const humanText = [headerLine, synthLine, errorLine].filter(Boolean).join("\n");

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      runId: live.runId,
      status: live.status,
      data: live,
    },
    humanText,
  };
}
