import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import {
  resolveEffectiveAccess,
  validateNodeAccessConflict,
} from "../src/contracts/index.js";
import { formatFlowScript, parseFlowScript, validateFlowGraph } from "../src/dsl/index.js";
import { partitionRunnableBatch, SimpleFlowRunner } from "../src/engine/index.js";
import {
  AntigravityCliDriver,
  ClaudeCliDriver,
  CodexCliDriver,
  ProviderRegistry,
  resolveLinkedWorktreeGitReadPaths,
} from "../src/providers/index.js";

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

function createEchoArgvBin(dir: string, name: string, outputMode: "claude" | "codex"): string {
  const file = join(dir, `${name}.mjs`);
  const body =
    outputMode === "claude"
      ? `const argv = process.argv.slice(2); console.log(JSON.stringify({ type: "result", session_id: "s-1", result: JSON.stringify(argv) }));`
      : `const argv = process.argv.slice(2); console.log(JSON.stringify({ type: "thread.started", thread_id: "t-1" })); console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(argv) } }));`;
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("access: resolves kind defaults, legacy readonly aliases, overrides, and rejects conflicts", () => {
  assert.equal(resolveEffectiveAccess({ id: "a", kind: "agent" }), "write");
  assert.equal(resolveEffectiveAccess({ id: "a", kind: "agent", readonly: true }), "readonly");
  assert.equal(resolveEffectiveAccess({ id: "a", kind: "agent", readonly: false }), "write");
  assert.equal(resolveEffectiveAccess({ id: "s", kind: "synthesize" }), "none");
  assert.equal(resolveEffectiveAccess({ id: "s", kind: "synthesize", access: "readonly" }), "readonly");
  assert.equal(resolveEffectiveAccess({ id: "s", kind: "synthesize" }, { access: "readonly" }), "readonly");

  assert.ok(validateNodeAccessConflict({ id: "bad", kind: "agent", access: "write", readonly: true }));
  assert.ok(validateNodeAccessConflict({ id: "bad2", kind: "synthesize", access: "none", readonly: false }));
  assert.ok(validateNodeAccessConflict({ id: "g", kind: "gate", access: "readonly" }));

  const parsed = parseFlowScript(`flow acc-rt "Access Roundtrip"
node a agent access=none "Pure text agent"
node b agent readonly "Readonly agent"
node s synthesize access=readonly from=[a, b] "Fact-checking synth"
a -> s
b -> s
`);
  assert.equal(parsed.nodes[0]?.access, "none");
  assert.equal(parsed.nodes[1]?.access, "readonly");
  assert.equal(parsed.nodes[2]?.access, "readonly");
  const formatted = formatFlowScript(parsed);
  assert.match(formatted, /node a agent access=none/);
  assert.match(formatted, /node b agent readonly/);
  assert.match(formatted, /node s synthesize access=readonly/);

  const conflicting = parseFlowScript(`flow bad-acc
node a agent access=write readonly "Conflict"
`);
  const check = validateFlowGraph(conflicting, []);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.ok(check.errors.some((e) => /conflicting access='write' and readonly=true/i.test(e)));
  }
});

test("access: ClaudeCliDriver enforces --tools/--strict-mcp-config, applies writeArgs only on write, and rejects conflicting extraArgs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-acc-claude-"));
  try {
    const bin = createEchoArgvBin(dir, "fake-claude", "claude");
    const driver = new ClaudeCliDriver("claude", {
      bin,
      writeArgs: ["--permission-mode", "bypassPermissions"],
    });

    const noneRes = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "synth",
      stepType: "synthesize",
      prompt: "Merge",
      sessionMode: "fresh",
      access: "none",
    });
    const noneArgs = JSON.parse(noneRes.text) as string[];
    assert.ok(noneArgs.includes("--tools") && noneArgs[noneArgs.indexOf("--tools") + 1] === "");
    assert.ok(noneArgs.includes("--strict-mcp-config"));
    assert.ok(!noneArgs.includes("bypassPermissions"), "writeArgs must not leak into access=none");

    const roRes = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "rev",
      stepType: "agent",
      prompt: "Inspect",
      sessionMode: "fresh",
      access: "readonly",
    });
    const roArgs = JSON.parse(roRes.text) as string[];
    assert.equal(roArgs[roArgs.indexOf("--tools") + 1], "Read,Glob,Grep,Bash");
    assert.equal(roArgs[roArgs.indexOf("--allowedTools") + 1], "Read,Glob,Grep,Bash");
    assert.ok(roArgs.includes("--strict-mcp-config"));
    assert.ok(!roArgs.includes("bypassPermissions"));

    const writeRes = await driver.invoke({
      providerId: "claude",
      cwd: dir,
      stepId: "impl",
      stepType: "agent",
      prompt: "Edit",
      sessionMode: "fresh",
      access: "write",
    });
    const writeArgs = JSON.parse(writeRes.text) as string[];
    assert.ok(writeArgs.includes("bypassPermissions"), "writeArgs must apply on access=write");

    const unsafeDriver = new ClaudeCliDriver("claude-unsafe", {
      bin,
      extraArgs: ["--permission-mode", "bypassPermissions"],
    });
    assert.throws(() => unsafeDriver.validateAccess("readonly"), /conflicting with access='readonly'/i);
    assert.throws(() => unsafeDriver.validateAccess("none"), /conflicting with access='none'/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("access: CodexCliDriver places sandbox before resume, rejects access=none & extraArgs conflicts, and runner preflight catches them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-acc-codex-"));
  try {
    const bin = createEchoArgvBin(dir, "fake-codex", "codex");
    const driver = new CodexCliDriver("codex", { bin });

    const roRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "rev",
      stepType: "agent",
      prompt: "Audit",
      sessionMode: "resume",
      sessionId: "thr-99",
      access: "readonly",
    });
    const roArgs = JSON.parse(roRes.text) as string[];
    const sIdx = roArgs.indexOf("-s");
    const cIdx = roArgs.indexOf("-c");
    const rIdx = roArgs.indexOf("resume");
    assert.equal(roArgs[sIdx + 1], "read-only");
    assert.equal(roArgs[cIdx + 1], 'approval_policy="never"');
    assert.ok(sIdx > 0 && cIdx > sIdx && rIdx > cIdx);

    const wRes = await driver.invoke({
      providerId: "codex",
      cwd: dir,
      stepId: "impl",
      stepType: "agent",
      prompt: "Build",
      sessionMode: "fresh",
      access: "write",
    });
    const wArgs = JSON.parse(wRes.text) as string[];
    assert.equal(wArgs[wArgs.indexOf("-s") + 1], "workspace-write");
    assert.equal(wArgs[wArgs.indexOf("-c") + 1], 'approval_policy="never"');

    // Explicit approval_policy via -c / --ask-for-approval / -a / --full-auto suppresses default injection
    const explicitConfigDriver = new CodexCliDriver("codex-cfg", {
      bin,
      extraArgs: ["-c", 'approval_policy="on-request"'],
    });
    const explicitCfgRes = await explicitConfigDriver.invoke({
      providerId: "codex-cfg",
      cwd: dir,
      stepId: "rev-cfg",
      stepType: "agent",
      prompt: "Audit",
      sessionMode: "fresh",
      access: "readonly",
    });
    const explicitCfgArgs = JSON.parse(explicitCfgRes.text) as string[];
    assert.equal(explicitCfgArgs[explicitCfgArgs.indexOf("-s") + 1], "read-only");
    assert.equal(
      explicitCfgArgs.filter((a) => a.includes("approval_policy=")).length,
      1,
      "must not duplicate approval_policy when caller supplies -c approval_policy=..."
    );
    assert.ok(!explicitCfgArgs.includes('approval_policy="never"'));

    const explicitAskDriver = new CodexCliDriver("codex-ask", {
      bin,
      extraArgs: ["--ask-for-approval", "untrusted"],
    });
    const explicitAskRes = await explicitAskDriver.invoke({
      providerId: "codex-ask",
      cwd: dir,
      stepId: "rev-ask",
      stepType: "agent",
      prompt: "Audit",
      sessionMode: "fresh",
      access: "readonly",
    });
    const explicitAskArgs = JSON.parse(explicitAskRes.text) as string[];
    assert.ok(!explicitAskArgs.includes('approval_policy="never"'));

    const fullAutoWriteDriver = new CodexCliDriver("codex-auto", {
      bin,
      writeArgs: ["--full-auto"],
    });
    const fullAutoWriteRes = await fullAutoWriteDriver.invoke({
      providerId: "codex-auto",
      cwd: dir,
      stepId: "impl-auto",
      stepType: "agent",
      prompt: "Edit",
      sessionMode: "fresh",
      access: "write",
    });
    const fullAutoWriteArgs = JSON.parse(fullAutoWriteRes.text) as string[];
    assert.ok(fullAutoWriteArgs.includes("--full-auto"));
    assert.ok(!fullAutoWriteArgs.includes("-s"));
    assert.ok(!fullAutoWriteArgs.includes('approval_policy="never"'));

    // writeArgs approval policy must NOT leak into readonly mode
    const fullAutoRoRes = await fullAutoWriteDriver.invoke({
      providerId: "codex-auto",
      cwd: dir,
      stepId: "rev-auto",
      stepType: "agent",
      prompt: "Audit",
      sessionMode: "fresh",
      access: "readonly",
    });
    const fullAutoRoArgs = JSON.parse(fullAutoRoRes.text) as string[];
    assert.equal(fullAutoRoArgs[fullAutoRoArgs.indexOf("-s") + 1], "read-only");
    assert.equal(fullAutoRoArgs[fullAutoRoArgs.indexOf("-c") + 1], 'approval_policy="never"');
    assert.ok(!fullAutoRoArgs.includes("--full-auto"));

    assert.throws(() => driver.validateAccess("none"), /does not support access='none'/i);

    const dupSandboxDriver = new CodexCliDriver("codex-dup", {
      bin: process.execPath,
      extraArgs: ["-s", "read-only", "-s", "workspace-write"],
    });
    assert.throws(
      () => dupSandboxDriver.validateAccess("readonly"),
      /conflicting with access='readonly'/i
    );

    const registry = new ProviderRegistry();
    registry.register(driver);
    const runner = new SimpleFlowRunner(dir, { registry });
    assert.throws(
      () =>
        runner.dryRun({
          cwd: dir,
          script: `flow bad-codex-synth
decision_provider codex
node s synthesize "Merge"
`,
        }),
      /does not support access='none'/i
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("access: partitionRunnableBatch isolates write and readonly nodes into separate batches", () => {
  const parsed = parseFlowScript(`flow rw-sep
node r1 agent readonly "Read 1"
node w1 agent "Write 1"
node r2 agent readonly "Read 2"
`);
  const first = partitionRunnableBatch(parsed, ["r1", "w1", "r2"]);
  assert.deepEqual(
    first.batch.map((n) => n.id),
    ["r1", "r2"]
  );
  assert.deepEqual(first.deferred, ["w1"]);
});

test("access: dryRun accessEffect reflects --settings permissions for antigravity readonly and none", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-acc-agy-"));
  try {
    const runner = new SimpleFlowRunner(dir);
    const plan = runner.dryRun({
      cwd: dir,
      script: `flow agy-access
coding_provider antigravity
decision_provider antigravity
node rev agent readonly "Review"
node synth synthesize from=[rev] "Synthesize"
rev -> synth
`,
    });
    const revStep = plan.steps.find((s) => s.id === "rev");
    const synthStep = plan.steps.find((s) => s.id === "synth");
    assert.match(revStep?.accessEffect ?? "", /--settings allow read_file,command; deny write_file,edit_file/);
    assert.ok(!(revStep?.accessEffect ?? "").includes("--mode plan"));
    assert.match(synthStep?.accessEffect ?? "", /--settings deny all tools/);
    assert.ok(!(synthStep?.accessEffect ?? "").includes("--mode plan"));

    const codexPlan = runner.dryRun({
      cwd: dir,
      script: `flow codex-access
coding_provider codex
node rev agent readonly "Review"
node impl agent "Implement"
rev -> impl
`,
    });
    assert.match(
      codexPlan.steps.find((s) => s.id === "rev")?.accessEffect ?? "",
      /-s read-only, approval_policy=never/
    );
    assert.match(
      codexPlan.steps.find((s) => s.id === "impl")?.accessEffect ?? "",
      /-s workspace-write, approval_policy=never; \.git is read-only/
    );

    const dshPlan = runner.dryRun({
      cwd: dir,
      script: `flow dsh-access
coding_provider dsh
decision_provider dsh
node rev agent readonly "Review"
node impl agent "Implement"
node synth synthesize from=[rev] "Synthesize"
rev -> impl -> synth
`,
    });
    assert.match(
      dshPlan.steps.find((s) => s.id === "rev")?.accessEffect ?? "",
      /--permission-mode read-only --approval-policy never \(best-effort readonly\)/
    );
    assert.match(
      dshPlan.steps.find((s) => s.id === "impl")?.accessEffect ?? "",
      /--permission-mode workspace-write --approval-policy never/
    );
    assert.match(
      dshPlan.steps.find((s) => s.id === "synth")?.accessEffect ?? "",
      /temp --patch disabling all 15 tool plugins \(hard zero-tool\)/
    );

    const qwenPlan = runner.dryRun({
      cwd: dir,
      script: `flow qwen-access
coding_provider qwen
decision_provider qwen
node rev agent readonly "Review"
node impl agent "Implement"
node synth synthesize from=[rev] "Synthesize"
rev -> impl -> synth
`,
    });
    assert.match(
      qwenPlan.steps.find((s) => s.id === "rev")?.accessEffect ?? "",
      /Read,Glob,Grep,Bash \(--tools\/--allowed-tools \+ strict MCP, best-effort readonly\)/
    );
    assert.match(
      qwenPlan.steps.find((s) => s.id === "impl")?.accessEffect ?? "",
      /--permission-mode bypass_permissions \(workspace write \+ tools\)/
    );
    assert.match(
      qwenPlan.steps.find((s) => s.id === "synth")?.accessEffect ?? "",
      /zero tools \(--tools "" --strict-mcp-config\)/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("access: AntigravityCliDriver mounts linked git worktree git-common-dir read-only only in readonly mode", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "sf-agy-wt-"));
  const cleanGitEnv: NodeJS.ProcessEnv = { ...process.env };
  delete cleanGitEnv.GIT_DIR;
  delete cleanGitEnv.GIT_WORK_TREE;
  delete cleanGitEnv.GIT_INDEX_FILE;
  delete cleanGitEnv.GIT_COMMON_DIR;
  delete cleanGitEnv.GIT_OBJECT_DIRECTORY;
  delete cleanGitEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;

  const git = (cwd: string, args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env: cleanGitEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  try {
    const nonGitDir = join(baseDir, "non-git");
    const mainRepo = join(baseDir, "main-repo");
    const mainSubdir = join(mainRepo, "nested", "sub");
    const linkedWt = join(baseDir, "linked-wt");
    const linkedSubdir = join(linkedWt, "nested", "sub");

    mkdirSync(nonGitDir, { recursive: true });
    mkdirSync(mainSubdir, { recursive: true });

    git(mainRepo, ["init", "-b", "main"]);
    git(mainRepo, ["config", "user.name", "SimpleFlow Test"]);
    git(mainRepo, ["config", "user.email", "test@simpleflow.local"]);
    writeFileSync(join(mainSubdir, "hello.txt"), "hello\n", "utf8");
    git(mainRepo, ["add", "."]);
    git(mainRepo, ["commit", "-m", "init"]);
    git(mainRepo, ["worktree", "add", "--detach", linkedWt, "HEAD"]);

    assert.deepEqual(resolveLinkedWorktreeGitReadPaths(join(baseDir, "does-not-exist")), []);
    assert.deepEqual(resolveLinkedWorktreeGitReadPaths(nonGitDir), []);
    assert.deepEqual(resolveLinkedWorktreeGitReadPaths(mainRepo), []);
    assert.deepEqual(resolveLinkedWorktreeGitReadPaths(mainSubdir), []);

    const expectedCommonDir = realpathSync(join(mainRepo, ".git"));
    const expectedDotGit = join(realpathSync(linkedWt), ".git");

    const bin = join(baseDir, "fake-agy-wt.mjs");
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
console.log(JSON.stringify({ conversation_id: "agy-wt-1", event: "init" }));
console.log(JSON.stringify({ result: { conversation_id: "agy-wt-1", status: "SUCCESS", response: JSON.stringify(args) } }));
`,
      "utf8"
    );
    chmodSync(bin, 0o755);
    const driver = new AntigravityCliDriver("antigravity", { bin });

    const invokeSettings = async (cwd: string, access: "readonly" | "none") => {
      const res = await driver.invoke({
        providerId: "antigravity",
        cwd,
        stepId: `s-${access}`,
        stepType: "agent",
        prompt: "inspect",
        sessionMode: "fresh",
        access,
      });
      const args = JSON.parse(res.text) as string[];
      const rawSettings = args[args.indexOf("--settings") + 1];
      assert.ok(rawSettings, "expected --settings argument");
      return JSON.parse(rawSettings) as { permissions: { allow?: string[]; deny?: string[] } };
    };

    assert.deepEqual(await invokeSettings(mainRepo, "readonly"), {
      permissions: { allow: ["read_file", "command"], deny: ["write_file", "edit_file"] },
    });
    assert.deepEqual(await invokeSettings(nonGitDir, "readonly"), {
      permissions: { allow: ["read_file", "command"], deny: ["write_file", "edit_file"] },
    });
    assert.deepEqual(await invokeSettings(linkedWt, "readonly"), {
      permissions: {
        allow: ["read_file", "command", `read_file(${expectedCommonDir})`, `read_file(${expectedDotGit})`],
        deny: ["write_file", "edit_file"],
      },
    });
    assert.deepEqual(await invokeSettings(linkedSubdir, "readonly"), {
      permissions: {
        allow: ["read_file", "command", `read_file(${expectedCommonDir})`, `read_file(${expectedDotGit})`],
        deny: ["write_file", "edit_file"],
      },
    });
    assert.deepEqual(await invokeSettings(linkedWt, "none"), {
      permissions: { deny: ["read_file", "write_file", "edit_file", "command"] },
    });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
