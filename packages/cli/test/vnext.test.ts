import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");

function runCli(args: string[], opts: { cwd?: string; home: string }) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd: opts.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      SIMPLEFLOW_HOME: opts.home,
    },
  });
}

test("vnext: pr-cross-vendor-review & pr-delta-reverify validate/lint cleanly and --inject-file appends on run & call", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-vnext-inject-"));
  const home = join(tmp, "home");
  const repo = join(tmp, "repo");
  mkdirSync(repo, { recursive: true });
  try {
    // All built-in presets pass `simpleflow lint --all` with 0 errors and 0 warnings
    const lintBuiltins = runCli(["lint", "--all", "--cwd", repo, "--json"], { cwd: repo, home });
    assert.equal(lintBuiltins.status, 0, lintBuiltins.stderr || lintBuiltins.stdout);
    const lintData = JSON.parse(lintBuiltins.stdout) as {
      ok: boolean;
      data: { errorCount: number; warningCount: number; findings: unknown[] };
    };
    assert.equal(lintData.ok, true);
    assert.equal(lintData.data.errorCount, 0);
    assert.equal(lintData.data.warningCount, 0, JSON.stringify(lintData.data.findings));

    for (const preset of ["headless-diff-review", "pr-cross-vendor-review", "pr-delta-reverify"]) {
      const dry = runCli(
        ["run", "--flow", preset, "--cwd", repo, "--input-json", '{"task":"Audit PR #42"}', "--dry-run", "--json"],
        { cwd: repo, home }
      );
      assert.equal(dry.status, 0, `${preset}: ${dry.stderr || dry.stdout}`);
    }

    // Repeatable --inject-file (both space and = forms) wired into run and call
    const f1 = join(repo, "brief-1.md");
    const f2 = join(repo, "brief-2.md");
    writeFileSync(f1, "INJECT_PART_ONE: check invariants", "utf8");
    writeFileSync(f2, "INJECT_PART_TWO: zero regressions", "utf8");

    const runRes = runCli(
      [
        "run",
        "--flow",
        "headless-diff-review",
        "--cwd",
        repo,
        "--input-json",
        '{"task":"Check inject-file"}',
        "--inject",
        "INLINE_HEADER",
        "--inject-file",
        "brief-1.md",
        `--inject-file=${f2}`,
        "--quiet",
        "--json",
      ],
      { cwd: repo, home }
    );
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
    const runEnv = JSON.parse(runRes.stdout) as { ok: boolean; runId: string; status: string };
    assert.equal(runEnv.ok, true);
    assert.equal(runEnv.status, "COMPLETED");

    const statePath = join(repo, ".simpleflow", "runs", runEnv.runId, "state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8")) as { inject?: string };
    assert.match(state.inject ?? "", /INLINE_HEADER/);
    assert.match(state.inject ?? "", /INJECT_PART_ONE/);
    assert.match(state.inject ?? "", /INJECT_PART_TWO/);

    const callRes = runCli(
      [
        "call",
        "agent",
        "--cwd",
        repo,
        "--provider",
        "mock",
        "--prompt",
        "Inspect diff",
        "--inject-file",
        "brief-1.md",
        "--inject-file",
        "brief-2.md",
        "--json",
      ],
      { cwd: repo, home }
    );
    assert.equal(callRes.status, 0, callRes.stderr || callRes.stdout);
    const callEnv = JSON.parse(callRes.stdout) as { ok: boolean; data: { outputText: string } };
    assert.equal(callEnv.ok, true);
    assert.ok(callEnv.data.outputText.length > 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("vnext: directory packs (global + project), list --pack, and lint findings (loops, refs, duplicates, budgets)", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-vnext-packs-"));
  const home = join(tmp, "home");
  const repo = join(tmp, "repo");
  mkdirSync(join(home, "packs", "team-sec", "lenses"), { recursive: true });
  mkdirSync(join(home, "packs", "team-sec", "flows"), { recursive: true });
  mkdirSync(join(repo, ".simpleflow", "packs", "repo-qa", "lenses"), { recursive: true });
  mkdirSync(join(repo, ".simpleflow", "packs", "repo-qa", "flows"), { recursive: true });

  try {
    writeFileSync(
      join(home, "packs", "team-sec", "lenses", "sec-check.yaml"),
      `id: sec-check\nname: Security Check\ntags: [security]\ndescription: Audit auth boundaries\nprompt: Check auth and secrets.\n`,
      "utf8"
    );
    writeFileSync(
      join(home, "packs", "team-sec", "flows", "sec-audit.sf"),
      `flow sec-audit "Security Pack Flow"\nnode a agent readonly lenses=[sec-check] "Audit {{input.task}}"\n`,
      "utf8"
    );
    // Project pack overrides `sec-check` lens to test cross-pack duplicate warning + project pack listing
    writeFileSync(
      join(repo, ".simpleflow", "packs", "repo-qa", "lenses", "sec-check.yaml"),
      `id: sec-check\nname: Repo Security Check\ntags: [security]\ndescription: Repo override\nprompt: ${"X".repeat(12500)}\n`,
      "utf8"
    );
    writeFileSync(
      join(repo, ".simpleflow", "packs", "repo-qa", "flows", "qa-loop.sf"),
      [
        'flow qa-loop "Bad Loop Flow"',
        `node a agent readonly lenses=[sec-check] "${"P".repeat(4100)} {{steps.missing_step.outputText}}"`,
        'node b agent readonly "Step B"',
        'node orphan agent readonly "Dead node"',
        'node bad_synth synthesize provider=codex "Codex synth with access=none"',
        "a -> b",
        "b -> a",
        "a -> bad_synth",
        "",
      ].join("\n"),
      "utf8"
    );

    const listAll = runCli(["list", "--cwd", repo], { cwd: repo, home });
    assert.equal(listAll.status, 0, listAll.stderr || listAll.stdout);
    assert.match(listAll.stdout, /sec-audit \[global:team-sec\]/);
    assert.match(listAll.stdout, /qa-loop \[project:repo-qa\]/);
    assert.match(listAll.stdout, /sec-check \[project:repo-qa\]/);

    const listFiltered = runCli(["list", "flows", "--cwd", repo, "--pack", "team-sec", "--json"], { cwd: repo, home });
    assert.equal(listFiltered.status, 0, listFiltered.stderr || listFiltered.stdout);
    const filteredJson = JSON.parse(listFiltered.stdout) as { data: { flows: Array<{ id: string; pack?: string }> } };
    assert.deepEqual(
      filteredJson.data.flows.map((f) => `${f.id}:${f.pack}`),
      ["sec-audit:team-sec"]
    );

    const lintRes = runCli(["lint", "--all", "--cwd", repo, "--json"], { cwd: repo, home });
    assert.equal(lintRes.status, 1, "expected lint errors on qa-loop");
    const lintJson = JSON.parse(lintRes.stdout) as {
      ok: boolean;
      data: { findings: Array<{ severity: string; code: string; flowId?: string }> };
    };
    const codes = new Set(lintJson.data.findings.map((f) => f.code));
    assert.ok(codes.has("DUPLICATE_ID_OVERRIDE"), `missing DUPLICATE_ID_OVERRIDE in ${[...codes].join(",")}`);
    assert.ok(codes.has("UNDEFINED_TEMPLATE_REF"), `missing UNDEFINED_TEMPLATE_REF in ${[...codes].join(",")}`);
    assert.ok(codes.has("ACCESS_CONFLICT"), `missing ACCESS_CONFLICT in ${[...codes].join(",")}`);
    assert.ok(codes.has("LOOP_BACKEDGE_MISSING_MAX"), `missing LOOP_BACKEDGE_MISSING_MAX in ${[...codes].join(",")}`);
    assert.ok(codes.has("UNREACHABLE_NODE"), `missing UNREACHABLE_NODE in ${[...codes].join(",")}`);
    assert.ok(codes.has("OVERSIZED_PROMPT"), `missing OVERSIZED_PROMPT in ${[...codes].join(",")}`);
    assert.ok(codes.has("OVERSIZED_LENS_STACK"), `missing OVERSIZED_LENS_STACK in ${[...codes].join(",")}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("vnext: RunLocator resolves inspect/status/resume/retry without --cwd and runs-index populates startedAt/finishedAt/error", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-vnext-locate-"));
  const home = join(tmp, "home");
  const repoA = join(tmp, "repo-a");
  const repoB = join(tmp, "repo-b");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });

  try {
    // 1. Start a gated run in repoA
    const startRes = runCli(
      ["run", "--flow", "diff-review-gate", "--cwd", repoA, "--input-json", '{"task":"Locate test"}', "--quiet", "--json"],
      { cwd: repoA, home }
    );
    assert.equal(startRes.status, 20, startRes.stderr || startRes.stdout);
    const { runId } = JSON.parse(startRes.stdout) as { runId: string };

    // 2. From repoB WITHOUT --cwd: status, inspect, resume --dry-run, and resume all resolve repoA automatically!
    const statusRes = runCli(["status", runId, "--json"], { cwd: repoB, home });
    assert.equal(statusRes.status, 0, statusRes.stderr || statusRes.stdout);
    assert.equal((JSON.parse(statusRes.stdout) as { runId: string }).runId, runId);

    const inspectRes = runCli(["inspect", runId, "--summary", "--json"], { cwd: repoB, home });
    assert.equal(inspectRes.status, 0, inspectRes.stderr || inspectRes.stdout);
    assert.equal((JSON.parse(inspectRes.stdout) as { runId: string }).runId, runId);

    const resumeDry = runCli(
      ["resume", runId, "--decision-json", '{"action":"approve","selectedItemIds":[]}', "--dry-run", "--json"],
      { cwd: repoB, home }
    );
    assert.equal(resumeDry.status, 0, resumeDry.stderr || resumeDry.stdout);

    const resumeRes = runCli(
      ["resume", runId, "--decision-json", '{"action":"approve","selectedItemIds":[]}', "--quiet", "--json"],
      { cwd: repoB, home }
    );
    assert.equal(resumeRes.status, 0, resumeRes.stderr || resumeRes.stdout);
    assert.equal((JSON.parse(resumeRes.stdout) as { status: string }).status, "COMPLETED");

    // 3. Simulate a FAILED run in repoA, then retry from repoB WITHOUT --cwd
    const headRes = runCli(
      ["run", "--flow", "headless-diff-review", "--cwd", repoA, "--input-json", '{"task":"Retry locate"}', "--quiet", "--json"],
      { cwd: repoA, home }
    );
    assert.equal(headRes.status, 0, headRes.stderr || headRes.stdout);
    const { runId: retryRunId } = JSON.parse(headRes.stdout) as { runId: string };
    const stateFile = join(repoA, ".simpleflow", "runs", retryRunId, "state.json");
    const st = JSON.parse(readFileSync(stateFile, "utf8")) as {
      status: string;
      cursor: { frontier: string[] };
      steps: Record<string, { status: string; error?: string }>;
    };
    st.status = "FAILED";
    st.cursor.frontier = ["synth"];
    st.steps.synth!.status = "FAILED";
    st.steps.synth!.error = "simulated failure";
    writeFileSync(stateFile, JSON.stringify(st, null, 2), "utf8");

    const retryDry = runCli(["retry", retryRunId, "--step", "synth", "--dry-run", "--json"], { cwd: repoB, home });
    assert.equal(retryDry.status, 0, retryDry.stderr || retryDry.stdout);

    const retryRes = runCli(["retry", retryRunId, "--step", "synth", "--quiet", "--json"], { cwd: repoB, home });
    assert.equal(retryRes.status, 0, retryRes.stderr || retryRes.stdout);
    assert.equal((JSON.parse(retryRes.stdout) as { status: string }).status, "COMPLETED");

    // 4. Inspect runs-index.jsonl entries: startedAt & finishedAt populated cleanly, zero `null` values
    const indexPath = join(home, "runs-index.jsonl");
    const rawLines = readFileSync(indexPath, "utf8").trim().split("\n").filter(Boolean);
    assert.ok(rawLines.length > 0);
    const completedEntries = rawLines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => e.runId === runId && e.status === "COMPLETED");
    assert.ok(completedEntries.length >= 1, "expected COMPLETED entry in runs-index.jsonl");
    const lastCompleted = completedEntries[completedEntries.length - 1]!;
    assert.equal(typeof lastCompleted.startedAt, "string");
    assert.equal(typeof lastCompleted.finishedAt, "string");
    assert.equal(lastCompleted.error, undefined);
    for (const line of rawLines) {
      assert.doesNotMatch(line, /:\s*null\b/, `runs-index.jsonl must not contain null values: ${line}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
