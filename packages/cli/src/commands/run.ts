import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RunStore, SimpleFlowRunner, type CliEnvelope, type RunState } from "@simpleflow/core";
import { getBoolFlag, getStringArrayFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { createStderrProgressReporter, resolveProgressMode } from "../progress.js";

export function mapRunExitCode(status: RunState["status"]): number {
  if (status === "COMPLETED") return 0;
  if (status === "WAITING_HUMAN") return 20;
  return 1;
}

export function buildRunEnvelope(state: RunState): CliEnvelope {
  const outputs: Record<string, unknown> = {};
  for (const [id, rec] of Object.entries(state.steps)) {
    outputs[id] = {
      status: rec.status,
      provider: rec.provider,
      model: rec.model,
      lenses: rec.lenses,
      artifactPath: rec.artifactPath,
      sessionId: rec.sessionId,
      degradedFromFork: rec.degradedFromFork,
      ...(rec.ok !== undefined ? { ok: rec.ok } : {}),
      ...(rec.exitCode !== undefined ? { exitCode: rec.exitCode } : {}),
      data: rec.data,
    };
  }
  return {
    ok: state.status === "COMPLETED" || state.status === "WAITING_HUMAN",
    runId: state.runId,
    status: state.status,
    currentStep: state.currentStep,
    outputs,
    pendingGate: state.pendingGate,
    error: state.error,
  };
}

export async function handleRun(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const flowRef = getStringFlag(parsed.flags, "flow");
  const inlineScript = getStringFlag(parsed.flags, "script");
  const scriptStdin = getBoolFlag(parsed.flags, "script-stdin");

  const sourcesCount = [Boolean(flowRef), inlineScript !== undefined, scriptStdin].filter(Boolean).length;
  if (sourcesCount === 0) {
    throw new Error("Specify '--flow <name|path>', '--script <sf>', or '--script-stdin' for 'run' command.");
  }
  if (sourcesCount > 1) {
    throw new Error("Specify only one of '--flow', '--script', or '--script-stdin'.");
  }

  const script = scriptStdin ? readFileSync(0, "utf8") : inlineScript;

  const inputFile = getStringFlag(parsed.flags, "input-file");
  const inputJson = getStringFlag(parsed.flags, "input-json");
  if (inputFile && inputJson) {
    throw new Error("Specify either '--input-file' or '--input-json', not both.");
  }
  let input: Record<string, unknown> = {};
  if (inputFile) {
    const parsedInput = JSON.parse(readFileSync(resolve(cwd, inputFile), "utf8")) as unknown;
    if (!parsedInput || typeof parsedInput !== "object" || Array.isArray(parsedInput)) {
      throw new Error("--input-file must contain a JSON object.");
    }
    input = parsedInput as Record<string, unknown>;
  } else if (inputJson) {
    const parsedInput = JSON.parse(inputJson) as unknown;
    if (!parsedInput || typeof parsedInput !== "object" || Array.isArray(parsedInput)) {
      throw new Error("--input-json must be a JSON object.");
    }
    input = parsedInput as Record<string, unknown>;
  }

  const lensesRaw = getStringFlag(parsed.flags, "lenses");
  const extraLenses = lensesRaw
    ? lensesRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const injectBase = getStringFlag(parsed.flags, "inject");
  const injectFiles = getStringArrayFlag(parsed, "inject-file");
  const injectParts: string[] = [];
  if (injectBase) injectParts.push(injectBase);
  for (const filePath of injectFiles) {
    injectParts.push(readFileSync(resolve(cwd, filePath), "utf8"));
  }
  const inject = injectParts.length > 0 ? injectParts.join("\n\n") : undefined;
  const codingProvider = getStringFlag(parsed.flags, "provider");
  const decisionProvider = getStringFlag(parsed.flags, "decision-provider");
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const progressMode = resolveProgressMode(parsed.flags);

  const runner = new SimpleFlowRunner(cwd);
  if (dryRun) {
    const plan = runner.dryRun({
      flowRef,
      script,
      cwd,
      input,
      extraLenses,
      inject,
      codingProvider,
      decisionProvider,
    });
    const lines = [
      `[SIMPLEFLOW][DRY-RUN] flow=${plan.flowId} coding=${plan.codingProvider} decision=${plan.decisionProvider} nodes=${plan.steps.length} warnings=${plan.warnings.length}`,
      ...plan.steps.map((s) => {
        if (s.type === "gate") {
          const routed = s.routedActions?.join(",") ?? "";
          const term = s.terminalActions?.join(",") ?? "";
          return `  - ${s.id} [gate${s.reviewFrom ? ` review=${s.reviewFrom}` : ""}] routed=[${routed}] terminal=[${term}]`;
        }
        const ctxStr = s.contextInputs?.length ? ` ctx<=[${s.contextInputs.join(",")}]` : "";
        const inStr = s.inputRefs?.length ? ` input=[${s.inputRefs.join(",")}]` : "";
        const effStr = s.accessEffect ? ` (${s.accessEffect})` : "";
        return `  - ${s.id} [${s.type} ${s.effectiveProvider ?? s.provider ?? "default"} ${s.access ?? "write"}${s.sessionMode ? ` mode=${s.sessionMode}` : ""}]${ctxStr}${inStr}${effStr}`;
      }),
      ...plan.warnings.map((w) => `  [WARN][${w.code}] ${w.from} -> ${w.to}: ${w.message}`),
    ];
    return {
      exitCode: 0,
      envelope: { ok: true, data: plan },
      humanText: lines.join("\n"),
    };
  }

  const store = new RunStore(cwd);
  const progress = createStderrProgressReporter({
    mode: progressMode,
    runDirResolver: (id) => store.runDir(id),
  });
  let state: RunState;
  try {
    state = await runner.startRun({
      flowRef,
      script,
      cwd,
      input,
      extraLenses,
      inject,
      codingProvider,
      decisionProvider,
      onEvent: progress,
    });
  } finally {
    progress.stop();
  }

  return {
    exitCode: mapRunExitCode(state.status),
    envelope: buildRunEnvelope(state),
    humanText: `[SIMPLEFLOW][${state.status}] runId=${state.runId} flow=${state.flowId}${state.pendingGate ? ` gate=${state.pendingGate.stepId}` : ""}`,
  };
}
