import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");

let defaultTestHome: string;
before(() => {
  defaultTestHome = mkdtempSync(join(tmpdir(), "sf-cli-home-"));
});
after(() => {
  rmSync(defaultTestHome, { recursive: true, force: true });
});

function runCli(args: string[], input?: string, extraEnv?: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env, SIMPLEFLOW_HOME: defaultTestHome };
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: "utf8",
    input,
    env,
  });
}

test("cli: --help and validate --json succeed with exit code 0", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /SimpleFlow CLI/);

  const val = runCli(["validate", "--json"]);
  assert.equal(val.status, 0);
  const parsed = JSON.parse(val.stdout) as { ok: boolean; data: { flowCount: number; lensCount: number } };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.flowCount, 10);
  assert.ok(parsed.data.lensCount >= 19);
});

test("cli: run -> exit 20 WAITING_HUMAN -> resume approve -> exit 0 COMPLETED, plus dry-run and errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-"));
  try {
    const dry = runCli(["run", "--flow", "check-fix-review-gate", "--cwd", dir, "--dry-run", "--json"]);
    assert.equal(dry.status, 0);
    const dryJson = JSON.parse(dry.stdout) as { ok: boolean; data: { flowId: string } };
    assert.equal(dryJson.data.flowId, "check-fix-review-gate");

    const started = runCli([
      "run",
      "--flow",
      "check-fix-review-gate",
      "--cwd",
      dir,
      "--input-json",
      '{"task":"CLI test"}',
      "--json",
    ]);
    assert.equal(started.status, 20);
    const startEnv = JSON.parse(started.stdout) as { ok: boolean; runId: string; status: string };
    assert.equal(startEnv.ok, true);
    assert.equal(startEnv.status, "WAITING_HUMAN");

    const decisionPath = join(dir, "approve.json");
    writeFileSync(decisionPath, JSON.stringify({ action: "approve", selectedItemIds: [] }), "utf8");

    const resumed = runCli([
      "resume",
      startEnv.runId,
      "--cwd",
      dir,
      "--decision-file",
      decisionPath,
      "--json",
    ]);
    assert.equal(resumed.status, 0);
    const resEnv = JSON.parse(resumed.stdout) as { ok: boolean; status: string };
    assert.equal(resEnv.status, "COMPLETED");

    const inspected = runCli(["inspect", startEnv.runId, "--cwd", dir, "--events", "--json"]);
    assert.equal(inspected.status, 0);

    const listed = runCli(["list", "runs", "--cwd", dir, "--json"]);
    assert.equal(listed.status, 0);

    const bad = runCli(["unknown-cmd", "--json=true"]);
    assert.equal(bad.status, 1);
    const badJson = JSON.parse(bad.stdout) as { ok: boolean; error: string };
    assert.equal(badJson.ok, false);

    const badInput = runCli(["run", "--flow", "check-fix-review-gate", "--cwd", dir, "--input-json", "[]"]);
    assert.equal(badInput.status, 1);
    assert.match(badInput.stderr, /\[SIMPLEFLOW\]\[ERROR\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: supports --script, --script-stdin, call primitives, export --bundle-lenses, and format", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-script-"));
  try {
    const script = 'flow inline-cli "Inline CLI"\n\nnode a agent "Hello"\nnode b agent mode=resume from=a readonly "Check"\n\na -> b\n';
    const byStdin = runCli(["run", "--script-stdin", "--cwd", dir, "--json"], script);
    assert.equal(byStdin.status, 0, byStdin.stderr || byStdin.stdout);
    const stdinEnv = JSON.parse(byStdin.stdout) as { ok: boolean; status: string };
    assert.equal(stdinEnv.status, "COMPLETED");

    const callAgent = runCli([
      "call",
      "agent",
      "--cwd",
      dir,
      "--prompt",
      "Write module",
      "--lenses",
      "abstraction-level-check",
      "--json",
    ]);
    assert.equal(callAgent.status, 0, callAgent.stderr || callAgent.stdout);
    const agentEnv = JSON.parse(callAgent.stdout) as { ok: boolean; data: { sessionId: string } };
    assert.ok(agentEnv.data.sessionId);

    const callResumeReadonly = runCli([
      "call",
      "agent",
      "--cwd",
      dir,
      "--readonly",
      "--mode",
      "resume",
      "--session-id",
      agentEnv.data.sessionId,
      "--prompt",
      "Challenge work",
      "--json",
    ]);
    assert.equal(callResumeReadonly.status, 0, callResumeReadonly.stderr || callResumeReadonly.stdout);

    const callRemovedProbe = runCli(["call", "probe", "--cwd", dir, "--prompt", "Should fail", "--json"]);
    assert.equal(callRemovedProbe.status, 1);
    assert.match(callRemovedProbe.stdout, /simpleflow call <agent\|synthesize>/);

    const sampleOut = join(dir, "sample.txt");
    writeFileSync(sampleOut, "Review finding: tighten schema boundary", "utf8");
    const callSynth = runCli([
      "call",
      "synthesize",
      "--cwd",
      dir,
      "--from-file",
      sampleOut,
      "--json",
    ]);
    assert.equal(callSynth.status, 0, callSynth.stderr || callSynth.stdout);
    const synthEnv = JSON.parse(callSynth.stdout) as { ok: boolean; data: { structured: { verdict: string } } };
    assert.ok(synthEnv.data.structured.verdict);

    const exported = runCli(["export", "--flow", "check-fix-review-gate", "--bundle-lenses", "--cwd", dir, "--json"]);
    assert.equal(exported.status, 0);
    const expEnv = JSON.parse(exported.stdout) as { ok: boolean; data: { script: string } };
    assert.match(expEnv.data.script, /lens abstraction-level-check/);

    const sfFile = join(dir, "unformatted.sf");
    writeFileSync(sfFile, 'flow   fmt-demo\nnode a agent "Hi"\nnode b gate "Ok"\na->b\n', "utf8");
    const formatted = runCli(["format", sfFile, "--write", "--cwd", dir, "--json"]);
    assert.equal(formatted.status, 0);
    assert.match(readFileSync(sfFile, "utf8"), /a -> b/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: verify-golden passes all golden scenarios", () => {
  const res = runCli(["verify-golden", "--json"]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout) as { ok: boolean; data: { passed: number } };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.passed, 5);
});

test("cli: supports custom gate actions, resume --decision-json/--decision-stdin, and inspect --summary/--step", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-gate-"));
  try {
    const script = `flow agent-gate-cli "Agent -> Custom Gate"
node propose agent "Propose two options"
node decide gate actions=[choose_a, choose_b, abort] "Pick option"
node exec_a agent "Run A"
node exec_b agent "Run B"

propose -> decide
decide -> exec_a when="steps.decide.action == 'choose_a'" label="A"
decide -> exec_b when="steps.decide.action == 'choose_b'" label="B"
`;

    const started = runCli(["run", "--script-stdin", "--cwd", dir, "--json"], script);
    assert.equal(started.status, 20, started.stderr || started.stdout);
    const startEnv = JSON.parse(started.stdout) as {
      ok: boolean;
      runId: string;
      status: string;
      pendingGate?: {
        allowedActions: string[];
        upstream?: Array<{ stepId: string; summary: string; artifactPath?: string }>;
        routes?: Array<{ to: string; label?: string }>;
      };
    };
    assert.equal(startEnv.status, "WAITING_HUMAN");
    assert.deepEqual(startEnv.pendingGate?.allowedActions, ["choose_a", "choose_b", "abort"]);
    assert.equal(startEnv.pendingGate?.upstream?.[0]?.stepId, "propose");
    assert.ok(startEnv.pendingGate?.upstream?.[0]?.artifactPath);
    assert.equal(startEnv.pendingGate?.routes?.length, 2);

    const summaryRes = runCli(["inspect", startEnv.runId, "--cwd", dir, "--summary", "--json"]);
    assert.equal(summaryRes.status, 0, summaryRes.stderr || summaryRes.stdout);
    const summaryEnv = JSON.parse(summaryRes.stdout) as {
      ok: boolean;
      data: { steps: Array<{ id: string; outputChars: number; outputPreview?: string; artifactPath?: string }> };
    };
    assert.equal(summaryEnv.ok, true);
    const proposeSummary = summaryEnv.data.steps.find((s) => s.id === "propose");
    assert.ok(proposeSummary && proposeSummary.outputChars > 0 && proposeSummary.artifactPath);

    const stepRes = runCli(["inspect", startEnv.runId, "--cwd", dir, "--step", "propose", "--json"]);
    assert.equal(stepRes.status, 0, stepRes.stderr || stepRes.stdout);
    const stepEnv = JSON.parse(stepRes.stdout) as {
      ok: boolean;
      data: { step: { id: string; outputText: string }; artifactPath?: string };
    };
    assert.equal(stepEnv.data.step.id, "propose");
    assert.ok(stepEnv.data.step.outputText.length > 0);
    assert.ok(stepEnv.data.artifactPath);

    const resumedJson = runCli([
      "resume",
      startEnv.runId,
      "--cwd",
      dir,
      "--decision-json",
      '{"action":"choose_b","humanNote":"Ship B"}',
      "--json",
    ]);
    assert.equal(resumedJson.status, 0, resumedJson.stderr || resumedJson.stdout);
    const resEnv = JSON.parse(resumedJson.stdout) as { status: string; outputs: Record<string, unknown> };
    assert.equal(resEnv.status, "COMPLETED");
    assert.ok(resEnv.outputs.exec_b);
    assert.equal(resEnv.outputs.exec_a, undefined);

    const started2 = runCli(["run", "--script-stdin", "--cwd", dir, "--json"], script);
    assert.equal(started2.status, 20);
    const start2Env = JSON.parse(started2.stdout) as { runId: string };
    const resumedStdin = runCli(
      ["resume", start2Env.runId, "--cwd", dir, "--decision-stdin", "--json"],
      '{"action":"choose_a","humanNote":"Ship A"}'
    );
    assert.equal(resumedStdin.status, 0, resumedStdin.stderr || resumedStdin.stdout);
    const res2Env = JSON.parse(resumedStdin.stdout) as { status: string; outputs: Record<string, unknown> };
    assert.equal(res2Env.status, "COMPLETED");
    assert.ok(res2Env.outputs.exec_a);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: emits concise progress to stderr while keeping --json stdout pure, respects --quiet, and compacts resume --dry-run", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-obs-"));
  try {
    const script = [
      'flow obs-test "Observability Test"',
      "coding_provider mock",
      'node work agent "Do task"',
      'node gate1 gate actions=[ship, abort] "Ship?"',
      'node done agent "Wrap up"',
      "work -> gate1",
      'gate1 -> done when="steps.gate1.action == \'ship\'" label="Ship"',
    ].join("\n");

    // Non-quiet --json run: stdout is pure JSON, stderr has live progress
    const started = runCli(["run", "--script-stdin", "--cwd", dir, "--json"], script);
    assert.equal(started.status, 20);
    const startEnv = JSON.parse(started.stdout) as { ok: boolean; runId: string; status: string };
    assert.equal(startEnv.ok, true);
    assert.equal(startEnv.status, "WAITING_HUMAN");
    assert.match(started.stderr, /▶ work/);
    assert.match(started.stderr, /✓ work/);
    assert.match(started.stderr, /⚑ gate gate1 waiting/);

    // Compact resume --dry-run omits bulky pendingGate and predicts routes
    const dryRes = runCli([
      "resume",
      startEnv.runId,
      "--cwd",
      dir,
      "--decision-json",
      '{"action":"ship","humanNote":"Go"}',
      "--dry-run",
      "--json",
    ]);
    assert.equal(dryRes.status, 0, dryRes.stderr || dryRes.stdout);
    const dryEnv = JSON.parse(dryRes.stdout) as {
      ok: boolean;
      pendingGate?: unknown;
      data: {
        dryRun: boolean;
        gateStepId: string;
        action: string;
        predictedRoutes: Array<{ to: string }>;
      };
    };
    assert.equal(dryEnv.ok, true);
    assert.equal(dryEnv.pendingGate, undefined, "resume --dry-run must not dump full pendingGate");
    assert.equal(dryEnv.data.gateStepId, "gate1");
    assert.equal(dryEnv.data.predictedRoutes[0]?.to, "done");

    // resume --dry-run still validates invalid actions
    const badDry = runCli([
      "resume",
      startEnv.runId,
      "--cwd",
      dir,
      "--decision-json",
      '{"action":"bogus"}',
      "--dry-run",
      "--json",
    ]);
    assert.equal(badDry.status, 1);

    // --quiet suppresses stderr progress completely
    const quietRes = runCli([
      "resume",
      startEnv.runId,
      "--cwd",
      dir,
      "--decision-json",
      '{"action":"ship"}',
      "--quiet",
      "--json",
    ]);
    assert.equal(quietRes.status, 0, quietRes.stderr || quietRes.stdout);
    assert.equal(quietRes.stderr.trim(), "");
    const quietEnv = JSON.parse(quietRes.stdout) as { status: string };
    assert.equal(quietEnv.status, "COMPLETED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: supports foreground-agent status, --progress jsonl anchor, and inspect --latest --stream-tail --compact-gate", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-cli-agent-vis-"));
  try {
    const script = [
      'flow agent-vis "Agent Visibility"',
      "coding_provider mock",
      'node work agent "Do task"',
      'node gate1 gate actions=[ship, abort] "Ship?"',
      "work -> gate1",
    ].join("\n");

    const started = runCli(
      ["run", "--script-stdin", "--cwd", dir, "--progress", "jsonl", "--json"],
      script
    );
    assert.equal(started.status, 20, started.stderr || started.stdout);
    const startEnv = JSON.parse(started.stdout) as { ok: boolean; runId: string; status: string };
    assert.equal(startEnv.ok, true);
    assert.equal(startEnv.status, "WAITING_HUMAN");

    const stderrLines = started.stderr
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; runId?: string; statusCmd?: string });
    assert.equal(stderrLines[0]?.type, "run.anchor");
    assert.equal(stderrLines[0]?.runId, startEnv.runId);
    assert.match(stderrLines[0]?.statusCmd ?? "", new RegExp(`simpleflow status ${startEnv.runId} --json`));
    assert.ok(stderrLines.some((e) => e.type === "gate.waiting"));

    // Omit runId -> simpleflow status resolves latest active run in --cwd
    const statusRes = runCli(["status", "--cwd", dir, "--json"]);
    assert.equal(statusRes.status, 0, statusRes.stderr || statusRes.stdout);
    const statusEnv = JSON.parse(statusRes.stdout) as {
      ok: boolean;
      runId: string;
      status: string;
      data: {
        nextActionHint: string;
        counts: { completed: number; total: number };
        pendingGate?: { stepId: string; allowedActions: string[]; review?: unknown };
      };
    };
    assert.equal(statusEnv.ok, true);
    assert.equal(statusEnv.runId, startEnv.runId);
    assert.equal(statusEnv.status, "WAITING_HUMAN");
    assert.equal(statusEnv.data.nextActionHint, "resume_gate");
    assert.equal(statusEnv.data.pendingGate?.stepId, "gate1");
    assert.equal(statusEnv.data.pendingGate?.review, undefined);

    // inspect --latest --step work --stream-tail 5 --compact-gate
    const tailRes = runCli([
      "inspect",
      "--latest",
      "--cwd",
      dir,
      "--step",
      "work",
      "--stream-tail",
      "5",
      "--compact-gate",
      "--json",
    ]);
    assert.equal(tailRes.status, 0, tailRes.stderr || tailRes.stdout);
    const tailEnv = JSON.parse(tailRes.stdout) as {
      ok: boolean;
      runId: string;
      pendingGate?: { stepId: string; upstream?: unknown; upstreamStepIds?: string[] };
      data: { streamTail: { stepId: string; entries: unknown[]; totalEntries: number } };
    };
    assert.equal(tailEnv.ok, true);
    assert.equal(tailEnv.runId, startEnv.runId);
    assert.equal(tailEnv.data.streamTail.stepId, "work");
    assert.ok(Array.isArray(tailEnv.data.streamTail.entries));
    assert.equal(tailEnv.pendingGate?.stepId, "gate1");
    assert.equal(tailEnv.pendingGate?.upstream, undefined, "compact-gate must omit bulky upstream text");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
