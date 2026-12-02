import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FlowSchema, LensSchema } from "../src/contracts/index.js";
import { SimpleFlowRunner } from "../src/engine/index.js";
import {
  deriveWorkspaceId,
  listAggregatedRuns,
  listWorkspaces,
  loadConfig,
  loadFlows,
  loadLenses,
  locateRun,
  readRunsIndex,
  registerWorkspace,
  resolveDefaultRunsDir,
  saveUserFlow,
  saveUserLens,
  unregisterWorkspace,
} from "../src/store/index.js";

test("multi-project: three-tier asset scope (presets < global < project), raw config merge, and legacy user source compat", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "sf-home-"));
  const projDir = mkdtempSync(join(tmpdir(), "sf-proj-"));
  try {
    // Legacy 'user' source remains decodable (F15)
    assert.equal(
      LensSchema.parse({ id: "old-lens", name: "Old", prompt: "Check", source: "user" }).source,
      "user"
    );
    assert.equal(
      FlowSchema.parse({
        id: "old-flow",
        name: "Old",
        nodes: [{ id: "a", kind: "agent", prompt: "x" }],
        source: "user",
      }).source,
      "user"
    );

    // Save global lens & flow, then override lens in project
    const gLens = saveUserLens(
      projDir,
      { id: "shared-lens", name: "Global Lens", tags: ["g"], description: "g", prompt: "Global prompt" },
      { scope: "global", homeDir }
    );
    assert.equal(gLens.source, "global");

    const gFlow = saveUserFlow(
      projDir,
      { script: 'flow shared-flow "Global Flow"\nnode a agent "Global"\n' },
      loadLenses({ cwd: projDir, homeDir }),
      { scope: "global", homeDir }
    );
    assert.equal(gFlow.source, "global");

    const lensesWithGlobal = loadLenses({ cwd: projDir, homeDir });
    assert.equal(lensesWithGlobal.find((l) => l.id === "shared-lens")?.source, "global");

    const pLens = saveUserLens(
      projDir,
      { id: "shared-lens", name: "Project Override", tags: ["p"], description: "p", prompt: "Project prompt" },
      { scope: "project", homeDir }
    );
    assert.equal(pLens.source, "project");
    const lensesOverridden = loadLenses({ cwd: projDir, homeDir });
    assert.equal(lensesOverridden.find((l) => l.id === "shared-lens")?.name, "Project Override");
    assert.equal(loadFlows({ cwd: projDir, homeDir }).find((f) => f.id === "shared-flow")?.source, "global");

    // Raw config merge before Zod defaulting (F16)
    writeFileSync(
      join(homeDir, "config.yaml"),
      `defaultCodingProvider: claude
providers:
  claude:
    tier: cli
    kind: claude
    bin: /global/claude
    writeArgs:
      - --permission-mode
      - bypassPermissions
  codex-ro:
    tier: cli
    kind: codex
    bin: /global/codex
`,
      "utf8"
    );
    mkdirSync(join(projDir, ".simpleflow"), { recursive: true });
    writeFileSync(
      join(projDir, ".simpleflow", "config.yaml"),
      `providers:
  claude:
    model: claude-opus-test
`,
      "utf8"
    );

    const effective = loadConfig(projDir, { homeDir });
    assert.equal(effective.defaultCodingProvider, "claude");
    const claudeCfg = effective.providers.claude;
    assert.ok(claudeCfg && claudeCfg.tier === "cli");
    assert.equal(claudeCfg.bin, "/global/claude");
    assert.equal(claudeCfg.model, "claude-opus-test");
    assert.deepEqual(claudeCfg.writeArgs, ["--permission-mode", "bypassPermissions"]);
    assert.ok(effective.providers["codex-ro"], "Inherited global provider should be preserved");
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
    rmSync(projDir, { recursive: true, force: true });
  }
});

test("multi-project: SIMPLEFLOW_HOME isolation, partitioned SIMPLEFLOW_RUNS_DIR, RunLocator, and stale index detection", async () => {
  const prevHome = process.env.SIMPLEFLOW_HOME;
  const prevRunsDir = process.env.SIMPLEFLOW_RUNS_DIR;
  const homeDir = mkdtempSync(join(tmpdir(), "sf-mp-home-"));
  const runsRoot = mkdtempSync(join(tmpdir(), "sf-mp-runs-"));
  const repoA = mkdtempSync(join(tmpdir(), "sf-repo-a-"));
  const repoB = mkdtempSync(join(tmpdir(), "sf-repo-b-"));

  try {
    process.env.SIMPLEFLOW_HOME = homeDir;
    process.env.SIMPLEFLOW_RUNS_DIR = runsRoot;

    // Partitioned layout: <RUNS_DIR>/<slug>-<hash>
    const dirA = resolveDefaultRunsDir(repoA);
    const dirB = resolveDefaultRunsDir(repoB);
    assert.ok(dirA.startsWith(runsRoot) && dirA !== runsRoot);
    assert.notEqual(dirA, dirB);
    assert.ok(dirA.endsWith(deriveWorkspaceId(repoA)));

    const runnerA = new SimpleFlowRunner(repoA);
    const runA = await runnerA.startRun({
      cwd: repoA,
      script: 'flow a-flow "A"\ncoding_provider mock\nnode w agent "Do A"\n',
    });
    assert.equal(runA.status, "COMPLETED");

    const runnerB = new SimpleFlowRunner(repoB);
    const runB = await runnerB.startRun({
      cwd: repoB,
      script: 'flow b-flow "B"\ncoding_provider mock\nnode w agent "Do B"\n',
    });
    assert.equal(runB.status, "COMPLETED");

    // Both workspaces registered & both runs aggregated
    const workspaces = listWorkspaces();
    assert.equal(workspaces.length, 2);
    const allRuns = listAggregatedRuns({ scope: "all", cwd: repoA });
    assert.ok(allRuns.some((r) => r.runId === runA.runId));
    assert.ok(allRuns.some((r) => r.runId === runB.runId));

    // Locate repoB's run starting from repoA
    const locatedB = locateRun(runB.runId, { cwd: repoA });
    assert.equal(locatedB.cwd, repoB);
    assert.equal(locatedB.runsDir, dirB);

    // Deleting run directory marks index entry as stale rather than crashing
    rmSync(join(dirB, runB.runId), { recursive: true, force: true });
    const index = readRunsIndex();
    const staleB = index.entries.find((e) => e.runId === runB.runId);
    assert.equal(staleB?.stale, true);

    // Unregistering workspace succeeds without deleting other workspaces
    const wsB = registerWorkspace(repoB);
    assert.equal(unregisterWorkspace(wsB.id), true);
    assert.equal(listWorkspaces().length, 1);
  } finally {
    if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
    else process.env.SIMPLEFLOW_HOME = prevHome;
    if (prevRunsDir === undefined) delete process.env.SIMPLEFLOW_RUNS_DIR;
    else process.env.SIMPLEFLOW_RUNS_DIR = prevRunsDir;
    rmSync(homeDir, { recursive: true, force: true });
    rmSync(runsRoot, { recursive: true, force: true });
    rmSync(repoA, { recursive: true, force: true });
    rmSync(repoB, { recursive: true, force: true });
  }
});
