import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  RunEventSchema,
  RunStateSchema,
  type GateHistoryEntry,
  type RunEvent,
  type RunState,
} from "../contracts/index.js";

import { resolveDefaultRunsDir } from "./global-registry.js";

function sanitizeSegment(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    throw new Error(`Invalid run/step path segment '${raw}'.`);
  }
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export class RunStore {
  readonly runsDir: string;

  constructor(cwd: string, runsDirOverride?: string) {
    this.runsDir = resolveDefaultRunsDir(cwd, runsDirOverride);
  }

  runDir(runId: string): string {
    return join(this.runsDir, sanitizeSegment(runId));
  }

  createRunDir(runId: string): string {
    const dir = this.runDir(runId);
    mkdirSync(join(dir, "steps"), { recursive: true });
    return dir;
  }

  writeFlowSnapshot(runId: string, script: string): void {
    const dir = this.createRunDir(runId);
    writeFileSync(join(dir, "flow.sf"), script, "utf8");
  }

  loadFlowSnapshot(runId: string): string | undefined {
    const file = join(this.runDir(runId), "flow.sf");
    if (!existsSync(file)) return undefined;
    return readFileSync(file, "utf8");
  }

  appendEvent(runId: string, event: RunEvent): void {
    const parsed = RunEventSchema.parse(event);
    const dir = this.createRunDir(runId);
    appendFileSync(join(dir, "events.jsonl"), JSON.stringify(parsed) + "\n", "utf8");
  }

  writeState(state: RunState): void {
    const parsed = RunStateSchema.parse(state);
    const dir = this.createRunDir(parsed.runId);
    const target = join(dir, "state.json");
    const tmp = join(dir, `state.json.tmp.${process.pid}.${Date.now()}`);
    writeFileSync(tmp, JSON.stringify(parsed, null, 2) + "\n", "utf8");
    renameSync(tmp, target);
  }

  stepOutputPath(runId: string, stepKey: string): string {
    return join(this.runDir(runId), "steps", sanitizeSegment(stepKey), "output.txt");
  }

  writeStepArtifact(
    runId: string,
    stepKey: string,
    outputText: string,
    meta: Record<string, unknown>
  ): void {
    const stepDir = join(this.runDir(runId), "steps", sanitizeSegment(stepKey));
    mkdirSync(stepDir, { recursive: true });
    writeFileSync(join(stepDir, "output.txt"), outputText, "utf8");
    writeFileSync(join(stepDir, "meta.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
  }

  loadState(runId: string): RunState {
    const file = join(this.runDir(runId), "state.json");
    if (!existsSync(file)) {
      throw new Error(`Run '${runId}' not found at ${file}.`);
    }
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return RunStateSchema.parse(raw);
  }

  loadEvents(runId: string): RunEvent[] {
    const file = join(this.runDir(runId), "events.jsonl");
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.map((line) => RunEventSchema.parse(JSON.parse(line) as unknown));
  }

  listRunsDetailed(): { runs: RunState[]; warnings: string[] } {
    if (!existsSync(this.runsDir)) return { runs: [], warnings: [] };
    const entries = readdirSync(this.runsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    const states: RunState[] = [];
    const warnings: string[] = [];
    for (const entry of entries) {
      const stateFile = join(this.runsDir, entry.name, "state.json");
      if (!existsSync(stateFile)) continue;
      try {
        const parsed = RunStateSchema.parse(JSON.parse(readFileSync(stateFile, "utf8")) as unknown);
        states.push(parsed);
      } catch (err) {
        warnings.push(
          `Skipped unreadable run state '${stateFile}': ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    states.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { runs: states, warnings };
  }

  listRuns(): RunState[] {
    return this.listRunsDetailed().runs;
  }

  forkRun(
    sourceRunId: string,
    fromStepId: string,
    newRunId: string,
    cursor: RunState["cursor"],
    keepStepIds: Set<string>
  ): RunState {
    const source = this.loadState(sourceRunId);
    const snapshot = this.loadFlowSnapshot(sourceRunId) ?? source.flowScript;
    const now = new Date().toISOString();
    const keptSteps: RunState["steps"] = {};
    for (const [k, v] of Object.entries(source.steps)) {
      if (keepStepIds.has(k)) {
        keptSteps[k] = v;
      }
    }

    const keptGateHistory: GateHistoryEntry[] | undefined = source.gateHistory
      ? source.gateHistory.filter(
          (entry) =>
            keepStepIds.has(entry.gateId) &&
            entry.iteration <= (cursor.nodeVisitCounts[entry.gateId] ?? 0)
        )
      : undefined;

    const forked: RunState = {
      runId: newRunId,
      flowId: source.flowId,
      flowName: source.flowName,
      flowFilePath: source.flowFilePath,
      flowScript: snapshot,
      cwd: source.cwd,
      status: "RUNNING",
      input: { ...source.input },
      extraLenses: [...source.extraLenses],
      stepOverrides: source.stepOverrides ? { ...source.stepOverrides } : undefined,
      inject: source.inject,
      codingProviderOverride: source.codingProviderOverride,
      decisionProviderOverride: source.decisionProviderOverride,
      currentStep: undefined,
      cursor,
      steps: keptSteps,
      gateHistory: keptGateHistory && keptGateHistory.length > 0 ? keptGateHistory : undefined,
      pendingGate: undefined,
      error: undefined,
      forkedFrom: { runId: sourceRunId, stepId: fromStepId },
      createdAt: now,
      updatedAt: now,
    };

    this.createRunDir(newRunId);
    if (snapshot) {
      this.writeFlowSnapshot(newRunId, snapshot);
    }
    this.writeState(forked);
    return forked;
  }
}
