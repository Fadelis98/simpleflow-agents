import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GateDecisionSchema,
  loadLenses,
  SimpleFlowRunner,
  type CliEnvelope,
  type MockStepBehavior,
  type RunState,
  type SynthesizeResult,
} from "@simpleflow/core";
import { getStringFlag, type ParsedArgs } from "../args.js";

interface GoldenStepExpectation {
  action: "start" | "resume" | "forkFrom";
  fromStepId?: string;
  decision?: unknown;
  expectStatus: RunState["status"];
  expectGateStep?: string;
  expectIteration?: number;
  expectCompletedSteps?: string[];
  expectNotExecutedSteps?: string[];
  expectVisitCount?: Record<string, number>;
  expectExecutionOrder?: string[];
  expectSavedLensId?: string;
  expectSynthVerdict?: SynthesizeResult["verdict"];
  expectForkDegradedStep?: string;
}

interface GoldenScenario {
  id: string;
  description: string;
  flow?: string;
  script?: string;
  codingProvider?: string;
  decisionProvider?: string;
  input?: Record<string, unknown>;
  extraLenses?: string[];
  inject?: string;
  mockScript?: Record<string, MockStepBehavior>;
  steps: GoldenStepExpectation[];
}

function resolveScenariosDir(): string {
  let current = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(current, "scenarios", "golden");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return resolve("scenarios", "golden");
}

function assertExpectations(
  scenarioId: string,
  idx: number,
  state: RunState,
  exp: GoldenStepExpectation,
  cwd: string
): void {
  const prefix = `[golden:${scenarioId} step ${idx}]`;
  assert.equal(state.status, exp.expectStatus, `${prefix} status`);
  if (exp.expectGateStep) {
    assert.equal(state.pendingGate?.stepId, exp.expectGateStep, `${prefix} pendingGate.stepId`);
  }
  if (exp.expectIteration !== undefined) {
    assert.equal(state.pendingGate?.iteration, exp.expectIteration, `${prefix} pendingGate.iteration`);
  }
  for (const sId of exp.expectCompletedSteps ?? []) {
    assert.equal(state.steps[sId]?.status, "COMPLETED", `${prefix} expected ${sId} COMPLETED`);
  }
  for (const sId of exp.expectNotExecutedSteps ?? []) {
    assert.equal(state.steps[sId], undefined, `${prefix} expected ${sId} not executed`);
  }
  for (const [sId, count] of Object.entries(exp.expectVisitCount ?? {})) {
    assert.equal(
      state.cursor.nodeVisitCounts[sId] ?? 0,
      count,
      `${prefix} expected visit count of ${sId}`
    );
  }
  if (exp.expectExecutionOrder) {
    assert.deepEqual(state.cursor.executionOrder, exp.expectExecutionOrder, `${prefix} executionOrder`);
  }
  if (exp.expectSavedLensId) {
    const lenses = loadLenses({ cwd });
    assert.ok(
      lenses.some((l) => l.id === exp.expectSavedLensId),
      `${prefix} expected saved lens '${exp.expectSavedLensId}'`
    );
  }
  if (exp.expectSynthVerdict) {
    const synth = Object.values(state.steps).find((s) => s.type === "synthesize")?.data as
      | SynthesizeResult
      | undefined;
    assert.equal(synth?.verdict, exp.expectSynthVerdict, `${prefix} synthesize verdict`);
  }
  if (exp.expectForkDegradedStep) {
    assert.equal(
      state.steps[exp.expectForkDegradedStep]?.degradedFromFork,
      true,
      `${prefix} expected degradedFromFork on ${exp.expectForkDegradedStep}`
    );
  }
}

export async function handleVerifyGolden(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const dir = resolve(getStringFlag(parsed.flags, "dir") ?? resolveScenariosDir());
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No golden scenarios found in ${dir}.`);
  }

  const prevHome = process.env.SIMPLEFLOW_HOME;
  const fakeHome = mkdtempSync(join(tmpdir(), "sf-golden-home-"));
  process.env.SIMPLEFLOW_HOME = fakeHome;
  const results: Array<{ id: string; ok: boolean; runId: string; eventsCount: number }> = [];

  try {
    for (const file of files) {
    const scenario = JSON.parse(readFileSync(join(dir, file), "utf8")) as GoldenScenario;
    const tempDir = mkdtempSync(join(tmpdir(), `sf-golden-${scenario.id}-`));
    try {
      const runner = new SimpleFlowRunner(tempDir);
      let state: RunState | undefined;

      for (let i = 0; i < scenario.steps.length; i += 1) {
        const step = scenario.steps[i]!;
        if (step.action === "start") {
          state = await runner.startRun({
            flowRef: scenario.flow,
            script: scenario.script,
            cwd: tempDir,
            input: scenario.input ?? {},
            extraLenses: scenario.extraLenses,
            inject: scenario.inject,
            codingProvider: scenario.codingProvider,
            decisionProvider: scenario.decisionProvider,
            mockScript: scenario.mockScript,
          });
        } else if (step.action === "resume") {
          assert.ok(state, `Scenario ${scenario.id}: cannot resume before start`);
          const decision = GateDecisionSchema.parse(step.decision);
          state = await runner.resumeRun(state.runId, decision, { mockScript: scenario.mockScript });
        } else if (step.action === "forkFrom") {
          assert.ok(state, `Scenario ${scenario.id}: cannot fork before start`);
          assert.ok(step.fromStepId, `Scenario ${scenario.id}: missing fromStepId`);
          state = await runner.forkAndRun(state.runId, step.fromStepId, {
            mockScript: scenario.mockScript,
          });
        }
        assert.ok(state);
        assertExpectations(scenario.id, i, state, step, tempDir);
      }

      assert.ok(state);
      const events = runner.getRunStore().loadEvents(state.runId);
      assert.ok(events.length > 0, `Scenario ${scenario.id}: expected persisted events`);
      results.push({ id: scenario.id, ok: true, runId: state.runId, eventsCount: events.length });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
  } finally {
    if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
    else process.env.SIMPLEFLOW_HOME = prevHome;
    rmSync(fakeHome, { recursive: true, force: true });
  }

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      data: {
        scenariosDir: dir,
        passed: results.length,
        results,
      },
    },
    humanText: `[SIMPLEFLOW][GOLDEN][PASS] Verified ${results.length} golden scenario(s): ${results.map((r) => r.id).join(", ")}`,
  };
}
