import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { FlowNode, RunState, StepRecord } from "../contracts/index.js";
import { spawnStreamingCli } from "../providers/base.js";
import { renderTemplate } from "../template.js";
import { emitRunEvent, type RunnerContext } from "./step-executors.js";
import { buildExprContext } from "./step-helpers.js";

const DEFAULT_CHECK_TIMEOUT_MS = 300_000;
const BARE_RUNNERS = new Set(["python", "python3", "node", "bash", "sh", "zsh", "bun", "tsx", "npx"]);

export function resolveCheckScriptPath(cmd: string[], cwd: string): string | undefined {
  const candidates: string[] = [];
  const first = cmd[0];
  const second = cmd[1];
  const isBareRunner = first !== undefined && !first.includes("/") && !first.includes("\\") && BARE_RUNNERS.has(first);

  if (isBareRunner && second) {
    candidates.push(second);
    if (first) candidates.push(first);
  } else {
    if (first) candidates.push(first);
    if (second) candidates.push(second);
  }

  for (const raw of candidates) {
    if (!raw || raw.startsWith("-")) continue;
    const resolved = isAbsolute(raw) ? raw : resolve(cwd, raw);
    if (existsSync(resolved)) {
      return resolved;
    }
  }
  return undefined;
}

export function computeFileSha256(filePath: string): string {
  const content = readFileSync(filePath);
  return createHash("sha256").update(content).digest("hex");
}

function tryParseJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function executeCheck(
  node: FlowNode,
  state: RunState,
  ctx: RunnerContext
): Promise<StepRecord> {
  const startedAt = new Date().toISOString();
  const iteration = state.cursor.nodeVisitCounts[node.id] ?? 1;

  if (!node.cmd || node.cmd.length === 0) {
    throw new Error(`Check node '${node.id}' must specify a non-empty 'cmd' array.`);
  }

  const tmplCtx = buildExprContext(state, ctx.flow);

  const renderedCmd = node.cmd.map((arg) => renderTemplate(arg, tmplCtx));
  const [bin, ...args] = renderedCmd;
  if (!bin) {
    throw new Error(`Check node '${node.id}' resolved to an empty command.`);
  }

  const runDir = ctx.store.runDir(state.runId);
  const stepKey = `${node.id}-iter${iteration}`;
  const artifactPath = ctx.store.stepOutputPath(state.runId, stepKey);
  const stepDir = dirname(artifactPath);

  const record: StepRecord = {
    id: node.id,
    type: node.kind,
    status: "RUNNING",
    iteration,
    command: renderedCmd,
    startedAt,
  };
  state.steps[node.id] = record;
  state.updatedAt = startedAt;
  ctx.store.writeState(state);

  emitRunEvent(ctx, state.runId, {
    type: "step.started",
    ts: startedAt,
    runId: state.runId,
    stepId: node.id,
    stepType: node.kind,
    iteration,
  });

  let failedEmitted = false;
  const failStep = (errorMsg: string): never => {
    if (!failedEmitted) {
      failedEmitted = true;
      const completedAt = new Date().toISOString();
      record.status = "FAILED";
      record.error = errorMsg;
      record.completedAt = completedAt;
      record.durationMs = Date.now() - Date.parse(startedAt);
      state.steps[node.id] = record;
      state.updatedAt = completedAt;
      try {
        ctx.store.writeState(state);
      } catch {
        // Best-effort state persistence when store fails
      }
      try {
        emitRunEvent(ctx, state.runId, {
          type: "step.failed",
          ts: completedAt,
          runId: state.runId,
          stepId: node.id,
          error: errorMsg,
          iteration,
          durationMs: record.durationMs,
        });
      } catch {
        // Best-effort event emission when store fails
      }
    }
    throw new Error(errorMsg);
  };

  try {
    mkdirSync(stepDir, { recursive: true });

    if (node.sha256) {
      const scriptPath = resolveCheckScriptPath(renderedCmd, ctx.cwd);
      if (!scriptPath) {
        failStep(`Check node '${node.id}' sha256 verification failed: could not resolve script file from cmd.`);
      }
      let actualSha: string;
      try {
        actualSha = computeFileSha256(scriptPath!);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        failStep(`Check node '${node.id}' sha256 verification failed reading '${scriptPath}': ${msg}`);
      }
      record.scriptSha256 = actualSha!;
      if (actualSha!.toLowerCase() !== node.sha256.toLowerCase()) {
        failStep(
          `Check node '${node.id}' sha256 mismatch for '${scriptPath}': expected ${node.sha256}, got ${actualSha!}.`
        );
      }
    }

    const env: NodeJS.ProcessEnv = {
      SIMPLEFLOW_RUN_ID: state.runId,
      SIMPLEFLOW_STEP_ID: node.id,
      SIMPLEFLOW_STEP_ITERATION: String(iteration),
      SIMPLEFLOW_CWD: ctx.cwd,
      SIMPLEFLOW_RUN_DIR: runDir,
      SIMPLEFLOW_STEP_DIR: stepDir,
    };
    if (ctx.flow.resourcesDir) {
      env.SIMPLEFLOW_PACK_RESOURCES = ctx.flow.resourcesDir;
    }

    const timeoutMs = ctx.timeoutOverrideMs ?? node.timeout_ms ?? DEFAULT_CHECK_TIMEOUT_MS;

    let res;
    try {
      res = await spawnStreamingCli({
        bin,
        args,
        cwd: ctx.cwd,
        timeoutMs,
        signal: ctx.signal,
        env,
        onLine: (stream, line) => {
          emitRunEvent(ctx, state.runId, {
            type: "step.stream",
            ts: new Date().toISOString(),
            runId: state.runId,
            stepId: node.id,
            stream,
            chunk: line,
          });
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failStep(`Check node '${node.id}' failed: ${msg}`);
    }

    const outputText = res!.stdout.trim() || res!.stderr.trim() || "";
    const reportPath = join(stepDir, "report.json");
    let parsedData: Record<string, unknown> | undefined;
    if (existsSync(reportPath)) {
      try {
        parsedData = tryParseJsonObject(readFileSync(reportPath, "utf8"));
      } catch {
        parsedData = undefined;
      }
    }
    if (!parsedData) {
      parsedData = tryParseJsonObject(res!.stdout);
    }

    if (node.output_schema === "JsonObject" && !parsedData) {
      failStep(`Check node '${node.id}' failed: output_schema=JsonObject required a valid JSON object.`);
    }

    const artifactContent =
      res!.stdout + (res!.stderr ? `\n--- stderr ---\n${res!.stderr}` : "");

    const completedAt = new Date().toISOString();
    record.status = "COMPLETED";
    record.exitCode = res!.exitCode;
    record.ok = res!.exitCode === 0;
    record.outputText = outputText;
    if (parsedData !== undefined) {
      record.data = parsedData;
    }
    record.artifactPath = artifactPath;
    record.completedAt = completedAt;
    record.durationMs = res!.durationMs;

    ctx.store.writeStepArtifact(
      state.runId,
      stepKey,
      artifactContent || `(exitCode=${res!.exitCode})\n`,
      record
    );

    state.steps[node.id] = record;
    state.updatedAt = completedAt;
    ctx.store.writeState(state);

    emitRunEvent(ctx, state.runId, {
      type: "step.completed",
      ts: completedAt,
      runId: state.runId,
      stepId: node.id,
      iteration,
      ok: record.ok,
      exitCode: record.exitCode,
      durationMs: res!.durationMs,
    });

    return record;
  } catch (err) {
    if (failedEmitted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    return failStep(`Check node '${node.id}' failed unexpectedly: ${msg}`);
  }
}
