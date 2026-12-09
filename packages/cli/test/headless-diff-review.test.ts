import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "../../../..");
const CLI_ENTRY = resolve(REPO_ROOT, "packages/cli/dist/index.js");

function runCli(args: string[], extraEnv?: Record<string, string>) {
  return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
}

test("headless-diff-review: completes with exit 0, emits structured contract, and inspect --summary matches", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-headless-"));
  const fakeHome = join(tmp, "sf-home");
  try {
    const runRes = runCli(
      [
        "run",
        "--flow",
        "headless-diff-review",
        "--cwd",
        tmp,
        "--input-json",
        '{"task":"Verify headless review contract"}',
        "--quiet",
        "--json",
      ],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);

    const env = JSON.parse(runRes.stdout) as {
      ok: boolean;
      runId: string;
      status: string;
      outputs: Record<
        string,
        {
          status: string;
          provider?: string;
          model?: string;
          lenses?: string[];
          artifactPath?: string;
          data?: {
            verdict?: string;
            summary?: string;
            actionable?: unknown[];
            tradeoffs?: unknown[];
            scopeRisks?: unknown[];
            noopNotes?: unknown[];
          };
        }
      >;
    };

    assert.equal(env.ok, true);
    assert.equal(env.status, "COMPLETED");
    assert.ok(env.runId.startsWith("run-"));

    for (const stepId of ["rev_arch", "rev_contract", "rev_reliability", "synth"]) {
      const step = env.outputs[stepId];
      assert.ok(step, `missing output for ${stepId}`);
      assert.equal(step.status, "COMPLETED");
      assert.equal(step.provider, "mock");
      assert.ok(Array.isArray(step.lenses) && step.lenses.length > 0, `missing lenses for ${stepId}`);
      assert.ok(step.artifactPath && existsSync(step.artifactPath), `missing artifactPath for ${stepId}`);
    }

    const synthData = env.outputs.synth?.data;
    assert.ok(synthData, "missing synth.data");
    assert.ok(typeof synthData.verdict === "string" && synthData.verdict.length > 0);
    assert.ok(typeof synthData.summary === "string" && synthData.summary.length > 0);
    assert.ok(Array.isArray(synthData.actionable));
    assert.ok(Array.isArray(synthData.tradeoffs));
    assert.ok(Array.isArray(synthData.scopeRisks));

    const inspectRes = runCli(["inspect", env.runId, "--summary", "--cwd", tmp, "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
    });
    assert.equal(inspectRes.status, 0, inspectRes.stderr || inspectRes.stdout);

    const inspected = JSON.parse(inspectRes.stdout) as {
      ok: boolean;
      runId: string;
      status: string;
      data: {
        flowId: string;
        steps: Array<{
          id: string;
          type: string;
          status: string;
          provider?: string;
          model?: string;
          lenses?: string[];
          artifactPath?: string;
          data?: { verdict?: string; summary?: string };
        }>;
      };
    };
    assert.equal(inspected.ok, true);
    assert.equal(inspected.runId, env.runId);
    assert.equal(inspected.status, "COMPLETED");
    assert.equal(inspected.data.flowId, "headless-diff-review");

    const synthSummary = inspected.data.steps.find((s) => s.id === "synth");
    assert.ok(synthSummary, "missing synth in inspect --summary");
    assert.equal(synthSummary.provider, "mock");
    assert.ok(Array.isArray(synthSummary.lenses) && synthSummary.lenses.length > 0);
    assert.equal(synthSummary.artifactPath, env.outputs.synth?.artifactPath);
    assert.equal(synthSummary.data?.verdict, synthData.verdict);
    assert.equal(synthSummary.data?.summary, synthData.summary);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("headless-diff-review: retry preserves runId and emits structured fields on recovery", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-headless-retry-"));
  const fakeHome = join(tmp, "sf-home");
  try {
    const runRes = runCli(
      [
        "run",
        "--flow",
        "headless-diff-review",
        "--cwd",
        tmp,
        "--input-json",
        '{"task":"Verify retry passthrough"}',
        "--quiet",
        "--json",
      ],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
    const initial = JSON.parse(runRes.stdout) as {
      runId: string;
      outputs: { synth?: { artifactPath?: string } };
    };
    const synthArtifact = initial.outputs.synth?.artifactPath;
    assert.ok(synthArtifact, "missing synth.artifactPath");

    // Simulate a failed synth step in persisted state.json so retry exercises recovery.
    const statePath = join(dirname(dirname(dirname(synthArtifact))), "state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8")) as {
      status: string;
      cursor: { frontier: string[] };
      steps: Record<string, { status: string; error?: string }>;
    };
    state.status = "FAILED";
    state.cursor.frontier = ["synth"];
    const synthStep = state.steps.synth;
    assert.ok(synthStep, "missing synth step in state.json");
    synthStep.status = "FAILED";
    synthStep.error = "simulated transient failure";
    writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

    const retryRes = runCli(["retry", initial.runId, "--step", "synth", "--cwd", tmp, "--quiet", "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
    });
    assert.equal(retryRes.status, 0, retryRes.stderr || retryRes.stdout);
    const retried = JSON.parse(retryRes.stdout) as {
      ok: boolean;
      runId: string;
      status: string;
      outputs: Record<
        string,
        {
          status: string;
          provider?: string;
          lenses?: string[];
          artifactPath?: string;
          data?: { verdict?: string; summary?: string };
        }
      >;
    };
    assert.equal(retried.ok, true);
    assert.equal(retried.runId, initial.runId);
    assert.equal(retried.status, "COMPLETED");
    assert.equal(retried.outputs.synth?.status, "COMPLETED");
    assert.ok(retried.outputs.synth?.artifactPath && existsSync(retried.outputs.synth.artifactPath));
    assert.ok(retried.outputs.synth?.data?.verdict);
    assert.ok(retried.outputs.synth?.data?.summary);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
