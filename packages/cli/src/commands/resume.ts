import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  applyRunFlowMetadata,
  buildExprContext,
  evaluateOutgoingEdges,
  GateDecisionSchema,
  loadFlowByRef,
  parseRunFlowSnapshot,
  RunStore,
  SimpleFlowRunner,
  type CliEnvelope,
  type Flow,
  type RunState,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { resolveRunStoreForCommand } from "./run-resolve.js";
import { createStderrProgressReporter, resolveProgressMode } from "../progress.js";
import { buildRunEnvelope, mapRunExitCode } from "./run.js";

function loadFlowForDryRun(store: RunStore, state: RunState, cwd: string): Flow | undefined {
  const snapshot = store.loadFlowSnapshot(state.runId) ?? state.flowScript;
  if (snapshot) {
    return applyRunFlowMetadata(parseRunFlowSnapshot(state.runId, snapshot), state);
  }
  try {
    return applyRunFlowMetadata(loadFlowByRef(state.flowFilePath ?? state.flowId, { cwd }), state);
  } catch {
    return undefined;
  }
}

export async function handleResume(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const runId = parsed.positionals[0];
  if (!runId) {
    throw new Error(
      "Missing <run_id> argument. Usage: simpleflow resume <run_id> (--decision-file <path> | --decision-json <json> | --decision-stdin)"
    );
  }
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const decisionFile = getStringFlag(parsed.flags, "decision-file");
  const decisionJson = getStringFlag(parsed.flags, "decision-json");
  const decisionStdin = getBoolFlag(parsed.flags, "decision-stdin");

  const sourcesCount = [decisionFile !== undefined, decisionJson !== undefined, decisionStdin].filter(Boolean).length;
  if (sourcesCount === 0) {
    throw new Error(
      "Specify '--decision-file <path>', '--decision-json <json>', or '--decision-stdin' for 'resume' command."
    );
  }
  if (sourcesCount > 1) {
    throw new Error("Specify only one of '--decision-file', '--decision-json', or '--decision-stdin'.");
  }

  const rawText = decisionStdin
    ? readFileSync(0, "utf8")
    : decisionJson !== undefined
      ? decisionJson
      : readFileSync(resolve(cwd, decisionFile!), "utf8");
  const rawDecision = JSON.parse(rawText) as unknown;
  const decision = GateDecisionSchema.parse(rawDecision);
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const progressMode = resolveProgressMode(parsed.flags);

  const { cwd: resolvedCwd, store } = resolveRunStoreForCommand(parsed, runId);

  if (dryRun) {
    const state = store.loadState(runId);
    if (state.status !== "WAITING_HUMAN" || !state.pendingGate) {
      throw new Error(`Run '${runId}' is '${state.status}', not WAITING_HUMAN.`);
    }
    const pending = state.pendingGate;
    if (!pending.allowedActions.includes(decision.action)) {
      throw new Error(
        `Gate action '${decision.action}' is not allowed for step '${pending.stepId}'. Allowed: [${pending.allowedActions.join(", ")}].`
      );
    }
    if (decision.saveNoteAsLens) {
      const promptText = (decision.saveNoteAsLens.prompt ?? decision.humanNote ?? "").trim();
      if (!promptText) {
        throw new Error("saveNoteAsLens requires either saveNoteAsLens.prompt or humanNote.");
      }
    }

    let predictedRoutes: Array<{ to: string; edgeId: string; label?: string }> = [];
    if (decision.action !== "abort") {
      const flow = loadFlowForDryRun(store, state, resolvedCwd);
      if (flow) {
        const simState: RunState = {
          ...state,
          steps: {
            ...state.steps,
            [pending.stepId]: {
              id: pending.stepId,
              type: "gate",
              status: "COMPLETED",
              iteration: pending.iteration,
              action: decision.action,
              decision,
              data: decision,
              startedAt: pending.requestedAt,
            },
          },
          cursor: {
            ...state.cursor,
            edgeFireCounts: { ...state.cursor.edgeFireCounts },
          },
        };
        const { firedEdges } = evaluateOutgoingEdges(
          flow,
          pending.stepId,
          buildExprContext(simState, flow),
          simState.cursor
        );
        predictedRoutes = firedEdges.map((edge) => ({
          to: edge.to,
          edgeId: edge.id,
          ...(edge.label ? { label: edge.label } : {}),
        }));
      }
    }

    return {
      exitCode: 0,
      envelope: {
        ok: true,
        runId,
        status: state.status,
        data: {
          dryRun: true,
          gateStepId: pending.stepId,
          iteration: pending.iteration,
          action: decision.action,
          allowedActions: pending.allowedActions,
          selectedItemCount: decision.selectedItemIds.length,
          staticRoutes: pending.routes ?? [],
          predictedRoutes,
        },
      },
      humanText: `[SIMPLEFLOW][DRY-RUN] Would resume runId=${runId} gate=${pending.stepId} action=${decision.action} next=[${predictedRoutes.map((r) => r.to).join(", ")}]`,
    };
  }

  const runner = new SimpleFlowRunner(resolvedCwd, { runsDir: store.runsDir });
  const progress = createStderrProgressReporter({
    mode: progressMode,
    runDirResolver: (id) => store.runDir(id),
  });
  let state: RunState;
  try {
    state = await runner.resumeRun(runId, decision, {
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
