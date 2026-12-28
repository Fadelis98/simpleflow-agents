import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const SERVER_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../../server/dist/index.js");

let testHome: string;
before(() => {
  testHome = mkdtempSync(join(tmpdir(), "sf-cli-failfast-home-"));
});
after(() => {
  rmSync(testHome, { recursive: true, force: true });
});

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: "utf8",
    env: { ...process.env, SIMPLEFLOW_HOME: testHome },
  });
}

test("cli-failfast: simpleflow run rejects unknown --base flag (space, =, short) with clear diagnostic and non-zero exit", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-ff-run-"));
  try {
    // Exact reproduction of keer bug: `simpleflow run --flow pr-delta-reverify --base abc`
    const res = runCli(["run", "--flow", "pr-delta-reverify", "--base", "abc", "--cwd", dir]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /\[SIMPLEFLOW\]\[ERROR\]/);
    assert.match(res.stderr, /Unknown option '--base' for command 'run'/);
    assert.match(res.stderr, /simpleflow run --help/);

    // Equals syntax `--base=abc`
    const resEq = runCli(["run", "--flow", "pr-delta-reverify", "--base=abc", "--cwd", dir]);
    assert.equal(resEq.status, 1);
    assert.match(resEq.stderr, /Unknown option '--base' for command 'run'/);

    // Trailing unknown flag without value must report unknown option, not misleading "requires a value"
    const resTail = runCli(["run", "--flow", "pr-delta-reverify", "--base"]);
    assert.equal(resTail.status, 1);
    assert.match(resTail.stderr, /Unknown option '--base' for command 'run'/);

    // Unknown short flag `-b` or `-f`
    const resShort = runCli(["run", "--flow", "pr-delta-reverify", "-b", "abc"]);
    assert.equal(resShort.status, 1);
    assert.match(resShort.stderr, /Unknown option '-b' for command 'run'/);

    // Valid flag for another subcommand (`--step` belongs to inspect/retry, not run)
    const resCross = runCli(["run", "--flow", "pr-delta-reverify", "--step", "synth"]);
    assert.equal(resCross.status, 1);
    assert.match(resCross.stderr, /Unknown option '--step' for command 'run'/);

    // Unexpected positional argument on `run`
    const resExtraPos = runCli(["run", "--flow", "pr-delta-reverify", "unexpected-extra"]);
    assert.equal(resExtraPos.status, 1);
    assert.match(resExtraPos.stderr, /Unexpected positional argument\(s\) for command 'run': unexpected-extra/);

    // `--json` envelope still emits structured `{ ok: false, error }`
    const resJson = runCli(["run", "--flow", "pr-delta-reverify", "--base", "abc", "--json"]);
    assert.equal(resJson.status, 1);
    const parsed = JSON.parse(resJson.stdout) as { ok: boolean; error: string };
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Unknown option '--base' for command 'run'/);

    // Positive: subcommand help, dash-prefixed value in known `--inject`, and valid pr-delta-reverify dry-run
    const helpRun = runCli(["run", "--help"]);
    assert.equal(helpRun.status, 0);
    assert.match(helpRun.stdout, /Usage:\n\s+simpleflow run/);

    const validDry = runCli([
      "run",
      "--flow",
      "pr-delta-reverify",
      "--cwd",
      dir,
      "--input-json",
      '{"task":"Re-verify delta diff HEAD~1..HEAD"}',
      "--inject",
      "- Verify blocker #1 is closed",
      "--dry-run",
      "--json",
    ]);
    assert.equal(validDry.status, 0, validDry.stderr || validDry.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli-failfast: all subcommands and root CLI reject unknown long/short flags and unexpected positionals", () => {
  // Root-level unknown options must NOT silently print help and exit 0
  for (const rootBad of [["--base", "main"], ["--unknown"], ["-x"], ["--json=bogus"]]) {
    const res = runCli(rootBad);
    assert.equal(res.status, 1, `root args ${JSON.stringify(rootBad)} must exit 1`);
    assert.match(res.stderr, /\[SIMPLEFLOW\]\[ERROR\]/);
  }

  // Every subcommand rejects unknown `--base` and `-z`
  const subcommands: Array<{ cmd: string; baseArgs: string[]; extraPosArgs: string[] }> = [
    { cmd: "doctor", baseArgs: ["doctor"], extraPosArgs: ["doctor", "extra"] },
    { cmd: "init", baseArgs: ["init", "--dry-run"], extraPosArgs: ["init", "extra"] },
    { cmd: "ui", baseArgs: ["ui", "--dry-run"], extraPosArgs: ["ui", "extra"] },
    { cmd: "serve", baseArgs: ["serve", "--dry-run"], extraPosArgs: ["serve", "extra"] },
    { cmd: "skill", baseArgs: ["skill", "path"], extraPosArgs: ["skill", "path", "extra"] },
    { cmd: "validate", baseArgs: ["validate"], extraPosArgs: ["validate", "extra"] },
    { cmd: "lint", baseArgs: ["lint", "--all"], extraPosArgs: ["lint", "--all", "extra.sf"] },
    { cmd: "list", baseArgs: ["list", "flows"], extraPosArgs: ["list", "flows", "extra"] },
    { cmd: "run", baseArgs: ["run", "--flow", "headless-diff-review"], extraPosArgs: ["run", "--flow", "headless-diff-review", "extra"] },
    { cmd: "call", baseArgs: ["call", "agent", "--prompt", "hi"], extraPosArgs: ["call", "agent", "extra", "--prompt", "hi"] },
    { cmd: "resume", baseArgs: ["resume", "run-123", "--decision-json", "{}"], extraPosArgs: ["resume", "run-123", "extra", "--decision-json", "{}"] },
    { cmd: "retry", baseArgs: ["retry", "run-123"], extraPosArgs: ["retry", "run-123", "extra"] },
    { cmd: "status", baseArgs: ["status", "run-123"], extraPosArgs: ["status", "run-123", "extra"] },
    { cmd: "inspect", baseArgs: ["inspect", "run-123"], extraPosArgs: ["inspect", "run-123", "extra"] },
    { cmd: "export", baseArgs: ["export", "--flow", "headless-diff-review"], extraPosArgs: ["export", "a", "b"] },
    { cmd: "format", baseArgs: ["format", "a.sf"], extraPosArgs: ["format", "a.sf", "b.sf"] },
    { cmd: "verify-golden", baseArgs: ["verify-golden"], extraPosArgs: ["verify-golden", "extra"] },
  ];

  for (const sc of subcommands) {
    const unknownLong = runCli([...sc.baseArgs, "--base", "origin/main"]);
    assert.equal(unknownLong.status, 1, `${sc.cmd} must reject --base`);
    assert.match(unknownLong.stderr, new RegExp(`Unknown option '--base' for command '${sc.cmd}'`));
    assert.match(unknownLong.stderr, new RegExp(`simpleflow ${sc.cmd} --help`));

    const unknownShort = runCli([...sc.baseArgs, "-z"]);
    assert.equal(unknownShort.status, 1, `${sc.cmd} must reject -z`);
    assert.match(unknownShort.stderr, new RegExp(`Unknown option '-z' for command '${sc.cmd}'`));

    const extraPos = runCli(sc.extraPosArgs);
    assert.equal(extraPos.status, 1, `${sc.cmd} must reject unexpected positional/conflict`);
    assert.match(extraPos.stderr, /\[SIMPLEFLOW\]\[ERROR\]/);

    const subHelp = runCli([sc.cmd, "--help"]);
    assert.equal(subHelp.status, 0, `${sc.cmd} --help must exit 0`);
    assert.match(subHelp.stdout, new RegExp(`simpleflow ${sc.cmd}`));
  }
});

test("cli-failfast: subcommand action/mode flag conflicts, -- separator, and simpleflow-server unknown option", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-ff-conflicts-"));
  try {
    // Subcommand-specific silent-ignore prevention
    assert.equal(runCli(["list", "runs", "--pack", "team-sec"]).status, 1);
    assert.equal(runCli(["skill", "path", "--target", "claude"]).status, 1);
    assert.equal(runCli(["skill", "print", "--force"]).status, 1);
    assert.equal(runCli(["call", "agent", "--prompt", "hi", "--from-file", "a.txt"]).status, 1);
    assert.equal(runCli(["call", "synthesize", "--mode", "resume"]).status, 1);
    assert.equal(runCli(["inspect", "run-123", "--latest"]).status, 1);
    assert.equal(runCli(["export", "--lens", "long-term-health", "--flow", "headless-diff-review"]).status, 1);
    assert.equal(runCli(["format", "a.sf", "--flow", "b.sf"]).status, 1);

    // Invalid boolean inline value
    const badBool = runCli(["validate", "--json=maybe"]);
    assert.equal(badBool.status, 1);
    assert.match(badBool.stderr, /Invalid boolean value 'maybe'/);

    // `--` end-of-options works for lint file paths
    const sfPath = join(dir, "valid.sf");
    writeFileSync(sfPath, 'flow ok-dash\nnode a agent readonly "Check"\n', "utf8");
    const lintDash = runCli(["lint", "--cwd", dir, "--", sfPath]);
    assert.equal(lintDash.status, 0, lintDash.stderr || lintDash.stdout);

    // Global `--json` before subcommand still works
    const globalJsonFirst = runCli(["--json", "validate", "--cwd", dir]);
    assert.equal(globalJsonFirst.status, 0, globalJsonFirst.stderr || globalJsonFirst.stdout);
    assert.equal((JSON.parse(globalJsonFirst.stdout) as { ok: boolean }).ok, true);

    // simpleflow-server also fails fast on unknown flags
    const srvBad = spawnSync(process.execPath, [SERVER_BIN, "--base", "abc"], { encoding: "utf8" });
    assert.equal(srvBad.status, 1);
    assert.match(srvBad.stderr, /Unknown option '--base'/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
