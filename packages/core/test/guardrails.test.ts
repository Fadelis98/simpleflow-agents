import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { CliProviderConfigSchema } from "../src/contracts/index.js";
import { parseFlowScript, validateFlowGraph } from "../src/dsl/index.js";
import { SimpleFlowRunner } from "../src/engine/index.js";
import { ProviderRegistry, type DriverInvokeRequest, type ProviderDriver } from "../src/providers/index.js";
import { buildLiveRunStatus, RunStore } from "../src/store/index.js";

let prevHome: string | undefined;
let testHome: string;
before(() => {
  prevHome = process.env.SIMPLEFLOW_HOME;
  testHome = mkdtempSync(join(tmpdir(), "sf-test-home-"));
  process.env.SIMPLEFLOW_HOME = testHome;
});
after(() => {
  if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
  else process.env.SIMPLEFLOW_HOME = prevHome;
  rmSync(testHome, { recursive: true, force: true });
});

test("validator: rejects dangling mode=fork and non-loop mode=resume without from=", () => {
  const badFork = parseFlowScript(`flow bad-fork
node a agent readonly "Frame"
node b agent access=write mode=fork "Implement"
a -> b
a ~> b
`);
  const forkRes = validateFlowGraph(badFork, []);
  assert.equal(forkRes.ok, false);
  if (!forkRes.ok) {
    assert.ok(forkRes.errors.some((e) => /mode=fork without 'from=<step_id>'/i.test(e)));
  }

  const badResume = parseFlowScript(`flow bad-resume
node a agent "Implement"
node b agent mode=resume "Revise"
a -> b
`);
  const resumeRes = validateFlowGraph(badResume, []);
  assert.equal(resumeRes.ok, false);
  if (!resumeRes.ok) {
    assert.ok(resumeRes.errors.some((e) => /mode=resume without 'from=<step_id>'/i.test(e)));
  }

  // Self-looping mode=resume without explicit from= remains valid
  const loopResume = parseFlowScript(`flow loop-resume
node fix agent mode=resume "Fix"
node g gate actions=[approve, retry, abort] "Check"
fix -> g
g -> fix when="steps.g.action == 'retry'" max=2
g ~> fix
`);
  assert.equal(validateFlowGraph(loopResume, []).ok, true);
});

test("warnings: detects CONTEXT_EDGE_RACE, GATE_LOOP_HISTORY_MISSING, synthesize disconnect, and PARALLEL_WRITE_BATCH", () => {
  const script = `flow multi-warn
node classify agent readonly "Classify"
node evidence agent readonly "Evidence"
node plan agent readonly "Plan"
node synth synthesize from=[evidence, plan] "Synth"
node g gate review=synth actions=[approve, retry, abort] "Gate"
node impl_a agent access=write mode=fresh "Impl A"
node impl_b agent access=write mode=fresh "Impl B"

classify -> [evidence, plan]
classify ~> [evidence, plan]
evidence ~> plan
[evidence, plan] -> synth -> g
g -> [evidence, plan] when="steps.g.action == 'retry'" max=2
g -> [impl_a, impl_b] when="steps.g.action == 'approve'"
`;
  const check = validateFlowGraph(parseFlowScript(script), []);
  assert.equal(check.ok, true);
  const codes = new Set(check.warnings.map((w) => w.code));
  assert.ok(codes.has("CONTEXT_EDGE_RACE"), "must flag evidence ~> plan sibling race");
  assert.ok(codes.has("GATE_LOOP_HISTORY_MISSING"), "must flag missing g ~> [...] in retry loop");
  assert.ok(codes.has("SILENT_CONTEXT_DISCONNECT"), "must flag synth -> g -> impl_a/impl_b disconnect");
  assert.ok(codes.has("PARALLEL_WRITE_BATCH"), "must flag concurrent write fan-out [impl_a, impl_b]");
});

test("dryRun: emits X-ray metadata and INPUT_KEY_UNUSED / INPUT_KEY_MISSING warnings", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-xray-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const script = `flow xray-test
coding_provider claude
decision_provider claude

node frame agent readonly "Inspect {{input.task}} at {{input.baseline}}"
node synth synthesize from=[frame] "Summarize"
node decide gate review=synth actions=[approve, retry, defer, abort] "Decide"

frame -> synth -> decide
decide -> frame when="steps.decide.action == 'retry'" max=1
decide ~> [frame, synth]
`;
    const plan = runner.dryRun({
      script,
      cwd: dir,
      input: { task: "Check API", extra_flag: "unused" },
    });

    const frameStep = plan.steps.find((s) => s.id === "frame");
    assert.equal(frameStep?.effectiveProvider, "claude");
    assert.match(frameStep?.accessEffect ?? "", /Read,Glob,Grep,Bash \(strict MCP, best-effort readonly\)/);
    assert.deepEqual(frameStep?.contextInputs, ["decide"]);
    assert.deepEqual(frameStep?.inputRefs, ["task", "baseline"]);

    const gateStep = plan.steps.find((s) => s.id === "decide");
    assert.equal(gateStep?.reviewFrom, "synth");
    assert.deepEqual(gateStep?.routedActions, ["retry"]);
    assert.deepEqual(gateStep?.terminalActions, ["approve", "defer", "abort"]);

    assert.ok(plan.warnings.some((w) => w.code === "INPUT_KEY_UNUSED" && w.to === "extra_flag"));
    assert.ok(plan.warnings.some((w) => w.code === "INPUT_KEY_MISSING" && w.to === "baseline"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parallel-write: auto-injects coordinator Owned-Paths contract upstream and sibling awareness downstream", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-par-write-"));
  const prompts = new Map<string, string>();
  const captureDriver: ProviderDriver = {
    id: "capture",
    kind: "mock",
    capabilities: {
      tier: "cli",
      supportsResume: true,
      supportsFork: true,
      supportsStreaming: true,
      supportedAccess: ["none", "readonly", "write"],
    },
    async invoke(req: DriverInvokeRequest) {
      prompts.set(req.stepId, req.prompt);
      return { providerId: req.providerId, text: `DONE:${req.stepId}`, durationMs: 1 };
    },
  };

  try {
    const registry = new ProviderRegistry();
    registry.register(captureDriver);
    const runner = new SimpleFlowRunner(dir, { registry });

    const script = `flow parallel-writes
coding_provider capture
decision_provider capture

node plan agent readonly name="Architecture Plan" "Split work across core and web."
node impl_core agent access=write name="Core Module" "Implement core slice."
node impl_web  agent access=write name="Web Module"  "Implement web slice."

plan -> [impl_core, impl_web]
plan ~> [impl_core, impl_web]
`;
    const state = await runner.startRun({ script, cwd: dir });
    assert.equal(state.status, "COMPLETED");

    const planPrompt = prompts.get("plan") ?? "";
    assert.match(planPrompt, /PARALLEL WRITE FAN-OUT COORDINATOR/);
    assert.match(planPrompt, /'impl_core' \(Core Module\)/);
    assert.match(planPrompt, /'impl_web' \(Web Module\)/);

    const corePrompt = prompts.get("impl_core") ?? "";
    assert.match(corePrompt, /CONCURRENT WRITE SIBLINGS/);
    assert.match(corePrompt, /'impl_web' \(Web Module\)/);

    const webPrompt = prompts.get("impl_web") ?? "";
    assert.match(webPrompt, /CONCURRENT WRITE SIBLINGS/);
    assert.match(webPrompt, /'impl_core' \(Core Module\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace-lock: blocks concurrent runs while write run is active, cleans stale locks, and allows parallel readonly runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-wlock-"));
  let releaseWriter: (() => void) | undefined;
  let writerStarted!: () => void;
  const writerReady = new Promise<void>((resolveReady) => {
    writerStarted = resolveReady;
  });

  const slowDriver: ProviderDriver = {
    id: "slow",
    kind: "mock",
    capabilities: {
      tier: "cli",
      supportsResume: true,
      supportsFork: true,
      supportsStreaming: true,
      supportedAccess: ["none", "readonly", "write"],
    },
    async invoke(req: DriverInvokeRequest) {
      if (req.stepId === "writer") {
        writerStarted();
        await new Promise<void>((res) => {
          releaseWriter = res;
        });
      }
      return { providerId: req.providerId, text: `OK:${req.stepId}`, durationMs: 1 };
    },
  };

  try {
    const registry = new ProviderRegistry();
    registry.register(slowDriver);
    const runner = new SimpleFlowRunner(dir, { registry });

    const writeFlow = `flow w-flow
coding_provider slow
node writer agent access=write "Edit files"
`;
    const readonlyFlow = `flow ro-flow
coding_provider slow
node reader agent readonly "Read files"
`;

    // Two concurrent read-only runs on the same cwd succeed
    const [ro1, ro2] = await Promise.all([
      runner.startRun({ script: readonlyFlow, cwd: dir }),
      runner.startRun({ script: readonlyFlow, cwd: dir }),
    ]);
    assert.equal(ro1.status, "COMPLETED");
    assert.equal(ro2.status, "COMPLETED");

    // Start an active write run and verify a second run on the same cwd fails fast with worktree guidance
    const writePromise = runner.startRun({ script: writeFlow, cwd: dir });
    await writerReady;

    await assert.rejects(
      () => runner.startRun({ script: readonlyFlow, cwd: dir }),
      /already has an active write-capable run.*git worktree/i
    );

    releaseWriter?.();
    const wState = await writePromise;
    assert.equal(wState.status, "COMPLETED");

    // Stale lock from a dead PID is cleaned up automatically
    const store = new RunStore(dir);
    writeFileSync(
      join(store.runsDir, ".active-write.lock"),
      JSON.stringify({ runId: "run-dead", pid: 9999999, cwd: dir, startedAt: new Date().toISOString() }),
      "utf8"
    );
    const afterStale = await runner.startRun({ script: readonlyFlow, cwd: dir });
    assert.equal(afterStale.status, "COMPLETED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("liveness-timeouts & status: defaults CLI to idle-timeout liveness, supports retry timeout overrides, and exposes latestSynthesis on FAILED runs", async () => {
  const cliCfg = CliProviderConfigSchema.parse({ kind: "codex" });
  assert.equal(cliCfg.timeoutMs, 0, "CLI providers default to no arbitrary wall-clock cap");
  assert.equal(cliCfg.idleTimeoutMs, 1_800_000, "CLI providers default to 30m idle liveness guard");

  const dir = mkdtempSync(join(tmpdir(), "sf-live-synth-"));
  const seenTimeouts: Array<{ stepId: string; timeoutMs?: number; idleTimeoutMs?: number }> = [];
  let failOnce = true;

  const probeDriver: ProviderDriver = {
    id: "probe-drv",
    kind: "mock",
    capabilities: {
      tier: "cli",
      supportsResume: true,
      supportsFork: true,
      supportsStreaming: true,
      supportedAccess: ["none", "readonly", "write"],
    },
    async invoke(req: DriverInvokeRequest) {
      seenTimeouts.push({ stepId: req.stepId, timeoutMs: req.timeoutMs, idleTimeoutMs: req.idleTimeoutMs });
      if (req.stepType === "synthesize") {
        const synth = {
          verdict: "MAJOR_REWORK",
          summary: "Critical loopback failures remain across all 19 cases.",
          actionable: [{ id: "F1", bucket: "actionable", severity: "blocker", title: "Loopback broken", detail: "Fix RX", sources: ["rev"] }],
          tradeoffs: [],
          scopeRisks: [],
          noopNotes: [],
        };
        return { providerId: req.providerId, text: JSON.stringify(synth), data: synth, durationMs: 1 };
      }
      if (req.stepId === "fix" && failOnce) {
        failOnce = false;
        throw new Error("Simulated timeout during fix");
      }
      return { providerId: req.providerId, text: `OK:${req.stepId}`, sessionId: `sess-${req.stepId}`, durationMs: 1 };
    },
  };

  try {
    const registry = new ProviderRegistry();
    registry.register(probeDriver);
    const runner = new SimpleFlowRunner(dir, { registry });

    const script = `flow synth-fail-retry
coding_provider probe-drv
decision_provider probe-drv

node rev agent readonly "Review"
node synth synthesize from=[rev] access=none "Summarize"
node fix agent access=write timeout=5000 "Apply fix"

rev -> synth -> fix
synth ~> fix
`;
    const failed = await runner.startRun({ script, cwd: dir });
    assert.equal(failed.status, "FAILED");

    const live = buildLiveRunStatus(new RunStore(dir), failed.runId);
    assert.equal(live.status, "FAILED");
    assert.equal(live.latestSynthesis?.stepId, "synth");
    assert.equal(live.latestSynthesis?.verdict, "MAJOR_REWORK");
    assert.equal(live.latestSynthesis?.actionableCount, 1);
    assert.match(live.latestSynthesis?.summary ?? "", /loopback failures/i);

    const retried = await runner.retryRun(failed.runId, { timeoutMs: 0, idleTimeoutMs: 900_000 });
    assert.equal(retried.status, "COMPLETED");
    const lastFixCall = seenTimeouts[seenTimeouts.length - 1];
    assert.equal(lastFixCall?.stepId, "fix");
    assert.equal(lastFixCall?.timeoutMs, 0);
    assert.equal(lastFixCall?.idleTimeoutMs, 900_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
