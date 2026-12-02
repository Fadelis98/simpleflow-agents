import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RunStore, type RunState } from "@simpleflow/core";
import { createSimpleFlowServer } from "../src/app.js";

async function waitForStatus(baseUrl: string, runId: string, expected: RunState["status"]): Promise<RunState> {
  for (let i = 0; i < 60; i += 1) {
    const res = await fetch(`${baseUrl}/api/runs/${runId}`);
    const body = (await res.json()) as { ok: boolean; state: RunState };
    if (body.state.status === expected) {
      return body.state;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for run '${runId}' to reach status '${expected}'.`);
}

test("server: multi-workspace control plane, live status endpoint, concurrent gate serialization, and T2 warnings", async () => {
  const prevHome = process.env.SIMPLEFLOW_HOME;
  const homeDir = mkdtempSync(join(tmpdir(), "sf-srv-home-"));
  const repoA = mkdtempSync(join(tmpdir(), "sf-srv-a-"));
  const repoB = mkdtempSync(join(tmpdir(), "sf-srv-b-"));
  const unregistered = mkdtempSync(join(tmpdir(), "sf-srv-unreg-"));
  process.env.SIMPLEFLOW_HOME = homeDir;

  const srv = createSimpleFlowServer({ cwd: repoA, port: 0 });
  try {
    const info = await srv.start();

    // Unregistered arbitrary cwd must be rejected (F14)
    const blockedRes = await fetch(`${info.url}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        script: 'flow unreg "Unreg"\ncoding_provider mock\nnode a agent "X"\n',
        cwd: unregistered,
      }),
    });
    assert.equal(blockedRes.status, 403);

    // Register repoB via /api/workspaces
    const regRes = await fetch(`${info.url}/api/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: repoB, name: "Sibling-Repo-Sim" }),
    });
    assert.equal(regRes.status, 201);
    const { workspace: wsB } = (await regRes.json()) as { workspace: { id: string; path: string } };

    // Launch a run targeting repoB
    const launchB = await fetch(`${info.url}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceId: wsB.id,
        script: 'flow b-flow "B Flow"\ncoding_provider mock\nnode a agent "Work in B"\n',
        input: {},
      }),
    });
    assert.equal(launchB.status, 202);
    const { runId: runIdB } = (await launchB.json()) as { runId: string };
    await waitForStatus(info.url, runIdB, "COMPLETED");

    // Verify run persisted in repoB's RunStore, NOT server's repoA RunStore (F12)
    assert.equal(new RunStore(repoA).listRuns().some((r) => r.runId === runIdB), false);
    assert.equal(new RunStore(repoB).listRuns().some((r) => r.runId === runIdB), true);

    // Aggregated runs endpoint returns repoB's run
    const allRes = (await (await fetch(`${info.url}/api/runs?scope=all`)).json()) as {
      runs: Array<{ runId: string; workspaceId: string }>;
    };
    assert.ok(allRes.runs.some((r) => r.runId === runIdB && r.workspaceId === wsB.id));

    // Explicit ?workspaceId=<wsA> must enforce workspace boundary on per-run endpoints (F1)
    const wsList = (await (await fetch(`${info.url}/api/workspaces`)).json()) as {
      defaultWorkspaceId: string;
    };
    const crossGet = await fetch(`${info.url}/api/runs/${runIdB}?workspaceId=${wsList.defaultWorkspaceId}`);
    assert.equal(crossGet.status, 404);
    const crossStream = await fetch(`${info.url}/api/runs/${runIdB}/stream?workspaceId=${wsList.defaultWorkspaceId}`);
    assert.equal(crossStream.status, 404);
    const sameGet = await fetch(`${info.url}/api/runs/${runIdB}?workspaceId=${wsB.id}`);
    assert.equal(sameGet.status, 200);

    // Concurrent POST /api/runs/:id/gate submissions must serialize cleanly (one 202, one 409) (F4)
    const gateLaunch = await fetch(`${info.url}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceId: wsB.id,
        script: `flow gate-race "Gate Race"
coding_provider mock
decision_provider mock
node a agent "Work"
node g gate "Approve"
a -> g
`,
        input: {},
      }),
    });
    assert.equal(gateLaunch.status, 202);
    const { runId: raceRunId } = (await gateLaunch.json()) as { runId: string };
    await waitForStatus(info.url, raceRunId, "WAITING_HUMAN");

    const gateBody = JSON.stringify({ action: "approve", selectedItemIds: [], extraLenses: [] });
    const [g1, g2] = await Promise.all([
      fetch(`${info.url}/api/runs/${raceRunId}/gate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: gateBody,
      }),
      fetch(`${info.url}/api/runs/${raceRunId}/gate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: gateBody,
      }),
    ]);
    const statuses = [g1.status, g2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [202, 409]);
    await waitForStatus(info.url, raceRunId, "COMPLETED");

    // GET /api/runs/:id/status returns compact live status & respects explicit ?workspaceId boundary
    const statusOk = await fetch(`${info.url}/api/runs/${raceRunId}/status?workspaceId=${wsB.id}`);
    assert.equal(statusOk.status, 200);
    const statusBody = (await statusOk.json()) as {
      ok: boolean;
      workspaceId: string;
      status: { runId: string; status: string; nextActionHint: string };
    };
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.workspaceId, wsB.id);
    assert.equal(statusBody.status.runId, raceRunId);
    assert.equal(statusBody.status.nextActionHint, "done");

    const statusCross = await fetch(
      `${info.url}/api/runs/${raceRunId}/status?workspaceId=${wsList.defaultWorkspaceId}`
    );
    assert.equal(statusCross.status, 404);

    // T2: corrupted workspaces.json surfaces warnings on GET /api/workspaces & GET /api/runs?scope=all without crashing
    writeFileSync(join(homeDir, "workspaces.json"), "{corrupted-json", "utf8");
    const corruptWsRes = await fetch(`${info.url}/api/workspaces`);
    assert.equal(corruptWsRes.status, 200);
    const corruptWsBody = (await corruptWsRes.json()) as { ok: boolean; warnings: string[] };
    assert.equal(corruptWsBody.ok, true);
    assert.ok(corruptWsBody.warnings.some((w) => w.includes("Failed to parse workspace registry")));

    const corruptRunsRes = await fetch(`${info.url}/api/runs?scope=all`);
    assert.equal(corruptRunsRes.status, 200);
    const corruptRunsBody = (await corruptRunsRes.json()) as { ok: boolean; warnings: string[] };
    assert.equal(corruptRunsBody.ok, true);
    assert.ok(corruptRunsBody.warnings.some((w) => w.includes("Failed to parse workspace registry")));
  } finally {
    await srv.stop();
    if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
    else process.env.SIMPLEFLOW_HOME = prevHome;
    rmSync(homeDir, { recursive: true, force: true });
    rmSync(repoA, { recursive: true, force: true });
    rmSync(repoB, { recursive: true, force: true });
    rmSync(unregistered, { recursive: true, force: true });
  }
});
