import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { RunStore, type Flow, type Lens, type RunEvent, type RunState } from "@simpleflow/core";
import { createSimpleFlowServer } from "../src/app.js";

let prevHome: string | undefined;
let testHome: string;
before(() => {
  prevHome = process.env.SIMPLEFLOW_HOME;
  testHome = mkdtempSync(join(tmpdir(), "sf-server-home-"));
  process.env.SIMPLEFLOW_HOME = testHome;
});
after(() => {
  if (prevHome === undefined) delete process.env.SIMPLEFLOW_HOME;
  else process.env.SIMPLEFLOW_HOME = prevHome;
  rmSync(testHome, { recursive: true, force: true });
});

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

test("server: serves health, flow CRUD/parse/export, SSE stream, inline script runs, Gate, and fork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-server-"));
  const webDir = mkdtempSync(join(tmpdir(), "sf-webdist-"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>SimpleFlow UI</body></html>", "utf8");

  const srv = createSimpleFlowServer({
    cwd: dir,
    webDistDir: webDir,
    port: 0,
  });

  try {
    const info = await srv.start();

    const htmlRes = await fetch(`${info.url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /SimpleFlow UI/);

    const traversalRes = await fetch(`${info.url}/..%2fetc%2fpasswd`);
    assert.ok(traversalRes.status === 200 || traversalRes.status === 404);
    assert.doesNotMatch(await traversalRes.text(), /root:x:/);

    const evilCors = await fetch(`${info.url}/api/health`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilCors.headers.get("access-control-allow-origin"), null);

    const localCors = await fetch(`${info.url}/api/health`, {
      headers: { Origin: "http://127.0.0.1:5173" },
    });
    assert.equal(localCors.headers.get("access-control-allow-origin"), "http://127.0.0.1:5173");

    const badEncoding = await fetch(`${info.url}/api/runs/%E0%A4%A`);
    assert.equal(badEncoding.status, 400);

    const health = (await (await fetch(`${info.url}/api/health`)).json()) as {
      ok: boolean;
      providers: Array<{ id: string }>;
    };
    assert.equal(health.ok, true);
    assert.ok(health.providers.some((p) => p.id === "mock"));

    const flowsRes = (await (await fetch(`${info.url}/api/flows`)).json()) as {
      ok: boolean;
      flows: Array<Flow & { rawScript?: string }>;
    };
    assert.ok(flowsRes.flows.some((f) => f.id === "check-fix-review-gate" && Boolean(f.rawScript)));

    // Flow parse / CRUD / export endpoints
    const badParseRes = await fetch(`${info.url}/api/flows/parse`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ script: "flow bad\nnode a bogus_kind\n" }),
    });
    const badParse = (await badParseRes.json()) as { ok: boolean; line?: number };
    assert.equal(badParse.ok, false);
    assert.equal(badParse.line, 2);

    const createFlowRes = await fetch(`${info.url}/api/flows`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        script: 'flow custom-api-flow "Custom API Flow"\n\nnode a agent lenses=[abstraction-level-check] "Work"\nnode b gate "Approve"\n\na -> b\n',
      }),
    });
    assert.equal(createFlowRes.status, 201);

    const updateFlowRes = await fetch(`${info.url}/api/flows/custom-api-flow`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        script: 'flow custom-api-flow "Updated API Flow"\n\nnode a agent lenses=[abstraction-level-check] "Work updated"\nnode b gate "Approve"\n\na -> b\n',
      }),
    });
    assert.equal(updateFlowRes.status, 200);

    const exportFlowRes = await fetch(`${info.url}/api/flows/export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ flowRef: "custom-api-flow", bundleLenses: true }),
    });
    const exported = (await exportFlowRes.json()) as { ok: boolean; script: string };
    assert.equal(exported.ok, true);
    assert.match(exported.script, /lens abstraction-level-check/);

    const missingLensExport = await fetch(`${info.url}/api/flows/export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        script: 'flow broken-export\nnode a agent readonly lenses=[missing-api-lens] "Hi"\n',
        bundleLenses: true,
      }),
    });
    assert.equal(missingLensExport.status, 400);

    // Launch run via inline script
    const inlineRunRes = await fetch(`${info.url}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        script: exported.script,
        input: { task: "Inline run check" },
        extraLenses: [],
      }),
    });
    assert.equal(inlineRunRes.status, 202);
    const { runId: inlineRunId } = (await inlineRunRes.json()) as { runId: string };
    await waitForStatus(info.url, inlineRunId, "WAITING_HUMAN");

    const delFlowRes = await fetch(`${info.url}/api/flows/custom-api-flow`, { method: "DELETE" });
    assert.equal(delFlowRes.status, 200);

    // Lenses & config endpoints
    const createLensRes = await fetch(`${info.url}/api/lenses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "api-lens",
        name: "API Lens",
        tags: ["custom"],
        description: "Created via API",
        prompt: "Check HTTP contract boundaries.",
      }),
    });
    assert.equal(createLensRes.status, 201);

    const updateLensRes = await fetch(`${info.url}/api/lenses/api-lens`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "API Lens Updated",
        tags: ["custom", "http"],
        description: "Updated via API",
        prompt: "Check HTTP contract boundaries and status codes.",
      }),
    });
    assert.equal(updateLensRes.status, 200);
    const updatedLensBody = (await updateLensRes.json()) as { lens: Lens };
    assert.equal(updatedLensBody.lens.name, "API Lens Updated");

    const delLensRes = await fetch(`${info.url}/api/lenses/api-lens`, { method: "DELETE" });
    assert.equal(delLensRes.status, 200);

    const cfgRes = await fetch(`${info.url}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        defaultCodingProvider: "mock",
        defaultDecisionProvider: "mock",
        providers: {},
      }),
    });
    assert.equal(cfgRes.status, 200);

    // Full check-fix-review-gate SSE + Gate + Fork
    const startRes = await fetch(`${info.url}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        flowRef: "check-fix-review-gate",
        input: { task: "Build server test flow" },
        extraLenses: [],
        stepOverrides: {
          rev_arch: {
            lenses: ["abstraction-level-check", "spec-completeness-audit"],
          },
        },
      }),
    });
    assert.equal(startRes.status, 202);
    const { runId } = (await startRes.json()) as { ok: boolean; runId: string };

    const abortSse = new AbortController();
    const sseRes = await fetch(`${info.url}/api/runs/${runId}/stream`, { signal: abortSse.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";

    const pumpSseUntil = async (needle: string): Promise<void> => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (sseBuffer.includes(needle)) return;
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
      throw new Error(`Did not observe '${needle}' on SSE stream. Buffer:\n${sseBuffer}`);
    };

    await pumpSseUntil("event: gate.waiting");
    const waiting1 = await waitForStatus(info.url, runId, "WAITING_HUMAN");
    assert.equal(waiting1.pendingGate?.iteration, 1);

    const badGateRes = await fetch(`${info.url}/api/runs/${runId}/gate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "revise",
        selectedItemIds: ["F1"],
        saveNoteAsLens: {
          id: "empty-note-lens",
          name: "Empty Note Lens",
          tags: ["review"],
        },
      }),
    });
    assert.equal(badGateRes.status, 400);

    const gate1Res = await fetch(`${info.url}/api/runs/${runId}/gate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "revise",
        selectedItemIds: ["F1"],
        humanNote: "Keep stateless; fix validation.",
        saveNoteAsLens: {
          id: "server-saved-lens",
          name: "Server Saved Lens",
          tags: ["review"],
        },
      }),
    });
    assert.equal(gate1Res.status, 202);

    await waitForStatus(info.url, runId, "WAITING_HUMAN");
    const lensesAfter = (await (await fetch(`${info.url}/api/lenses`)).json()) as { lenses: Lens[] };
    assert.ok(lensesAfter.lenses.some((l) => l.id === "server-saved-lens"));

    const gate2Res = await fetch(`${info.url}/api/runs/${runId}/gate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve", selectedItemIds: [] }),
    });
    assert.equal(gate2Res.status, 202);

    await pumpSseUntil("event: run.completed");
    const doneState = await waitForStatus(info.url, runId, "COMPLETED");
    assert.equal(doneState.status, "COMPLETED");

    const badForkRes = await fetch(`${info.url}/api/runs/${runId}/fork`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fromStepId: "nonexistent_step" }),
    });
    assert.equal(badForkRes.status, 400);

    const forkRes = await fetch(`${info.url}/api/runs/${runId}/fork`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fromStepId: "implement" }),
    });
    assert.equal(forkRes.status, 202);
    const { runId: forkedId } = (await forkRes.json()) as { runId: string };
    const forkedWaiting = await waitForStatus(info.url, forkedId, "WAITING_HUMAN");
    assert.equal(forkedWaiting.forkedFrom?.runId, runId);

    const runDetail = (await (await fetch(`${info.url}/api/runs/${runId}`)).json()) as {
      events: RunEvent[];
      flow?: Flow;
      rawScript?: string;
    };
    assert.ok(runDetail.events.some((e) => e.type === "lens.saved"));
    assert.ok(runDetail.events.some((e) => e.type === "edge.fired"));
    assert.equal(runDetail.flow?.id, "check-fix-review-gate");
    assert.match(runDetail.rawScript ?? "", /flow check-fix-review-gate/);

    abortSse.abort();
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true, force: true });
    rmSync(webDir, { recursive: true, force: true });
  }
});

test("server: tails external CLI events.jsonl incrementally with partial line buffering and Last-Event-ID resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-server-tail-"));
  const srv = createSimpleFlowServer({ cwd: dir, port: 0 });
  const store = new RunStore(dir);
  const runId = "run-external-tail-1";
  const ts = new Date().toISOString();

  store.createRunDir(runId);
  const state: RunState = {
    runId,
    flowId: "ext-flow",
    flowName: "External Flow",
    cwd: dir,
    status: "RUNNING",
    input: {},
    extraLenses: [],
    cursor: {
      readyQueue: [],
      edgeFireCounts: {},
      nodeVisitCounts: {},
      totalStepsExecuted: 0,
      executionOrder: [],
      pendingGateInjections: {},
    },
    steps: {},
    createdAt: ts,
    updatedAt: ts,
  };
  store.writeState(state);
  store.appendEvent(runId, { type: "run.started", ts, runId, flowId: "ext-flow", cwd: dir });

  try {
    const info = await srv.start();
    const eventsFile = join(store.runDir(runId), "events.jsonl");

    const abort1 = new AbortController();
    const sse1 = await fetch(`${info.url}/api/runs/${runId}/stream`, { signal: abort1.signal });
    assert.equal(sse1.status, 200);
    const reader1 = sse1.body!.getReader();
    const decoder = new TextDecoder();
    let buf1 = "";

    const pumpUntil = async (reader: ReadableStreamDefaultReader<Uint8Array>, getBuf: () => string, setBuf: (v: string) => void, needle: string) => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (getBuf().includes(needle)) return;
        const { value, done } = await reader.read();
        if (done) break;
        setBuf(getBuf() + decoder.decode(value, { stream: true }));
      }
      throw new Error(`Timeout waiting for '${needle}'. Got:\n${getBuf()}`);
    };

    await pumpUntil(reader1, () => buf1, (v) => { buf1 = v; }, "event: run.started");

    // Simulate external CLI writing a partial line first, then completing it
    const line2 = JSON.stringify({
      type: "step.stream",
      ts,
      runId,
      stepId: "ext_step",
      stream: "stdout",
      chunk: '{"type":"thread.started","thread_id":"thr-ext"}\n',
    });
    const half = Math.floor(line2.length / 2);
    appendFileSync(eventsFile, line2.slice(0, half), "utf8");
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(eventsFile, line2.slice(half) + "\n", "utf8");

    await pumpUntil(reader1, () => buf1, (v) => { buf1 = v; }, "event: step.stream");
    const idMatches = [...buf1.matchAll(/^id:\s*(\d+)$/gm)];
    assert.ok(idMatches.length >= 2, `Expected numeric byte-offset SSE ids, got:\n${buf1}`);
    const lastId = idMatches[idMatches.length - 1]![1]!;
    abort1.abort();

    // Append a third event after disconnect, then reconnect with Last-Event-ID
    store.appendEvent(runId, { type: "run.completed", ts, runId, status: "COMPLETED" });

    const abort2 = new AbortController();
    const sse2 = await fetch(`${info.url}/api/runs/${runId}/stream`, {
      signal: abort2.signal,
      headers: { "Last-Event-ID": lastId },
    });
    assert.equal(sse2.status, 200);
    const reader2 = sse2.body!.getReader();
    let buf2 = "";
    await pumpUntil(reader2, () => buf2, (v) => { buf2 = v; }, "event: run.completed");
    assert.ok(!buf2.includes("event: run.started"), "Last-Event-ID reconnect must not replay earlier events");
    abort2.abort();
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server: refuses non-loopback host by default unless allowNonLoopback is true", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-server-loopback-"));
  try {
    assert.throws(
      () => createSimpleFlowServer({ cwd: dir, host: "0.0.0.0", port: 0 }),
      /non-loopback host/i
    );
    const allowed = createSimpleFlowServer({ cwd: dir, host: "0.0.0.0", port: 0, allowNonLoopback: true });
    assert.ok(allowed.server);
    const ipv6Loopback = createSimpleFlowServer({ cwd: dir, host: "::1", port: 0 });
    assert.ok(ipv6Loopback.server);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server: returns 422 on legacy probe snapshot (F1), 400 on allow_noop JSON flow (F6), and 500 vs 404 on corrupt vs missing state.json (F9)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-server-f169-"));
  const srv = createSimpleFlowServer({ cwd: dir, port: 0 });
  const info = await srv.start();
  try {
    // F6: POST /api/flows rejects JSON flow containing removed allow_noop attribute with 400
    const badFlowRes = await fetch(`${info.url}/api/flows`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        flow: {
          id: "strict-check",
          name: "Strict Check",
          nodes: [{ id: "a", kind: "agent", prompt: "Hi", allow_noop: true }],
          edges: [],
        },
      }),
    });
    assert.equal(badFlowRes.status, 400);
    const badFlowBody = (await badFlowRes.json()) as { ok: boolean; error: string };
    assert.equal(badFlowBody.ok, false);
    assert.match(badFlowBody.error, /allow_noop|Unrecognized/i);

    const store = new RunStore(dir);
    const now = new Date().toISOString();

    // F1: GET /api/runs/:id returns 422 with LEGACY_PROBE_SNAPSHOT for pre-ADR-0009 snapshot
    const legacyRunId = "run-srv-legacy-001";
    store.createRunDir(legacyRunId);
    store.writeFlowSnapshot(
      legacyRunId,
      'flow old-srv\nnode impl agent "Work"\nnode p probe readonly "Probe"\nimpl -> p\n'
    );
    store.writeState({
      runId: legacyRunId,
      flowId: "old-srv",
      flowName: "old-srv",
      cwd: dir,
      status: "WAITING_HUMAN",
      input: {},
      extraLenses: [],
      cursor: {
        readyQueue: [],
        edgeFireCounts: {},
        nodeVisitCounts: { impl: 1 },
        totalStepsExecuted: 1,
        executionOrder: ["impl"],
        pendingGateInjections: {},
      },
      steps: {
        impl: { id: "impl", type: "agent", status: "COMPLETED", startedAt: now, completedAt: now },
      },
      createdAt: now,
      updatedAt: now,
    });
    const legacyRes = await fetch(`${info.url}/api/runs/${legacyRunId}`);
    assert.equal(legacyRes.status, 422);
    const legacyBody = (await legacyRes.json()) as { ok: boolean; code?: string; error: string };
    assert.equal(legacyBody.ok, false);
    assert.equal(legacyBody.code, "LEGACY_PROBE_SNAPSHOT");
    assert.match(legacyBody.error, /ADR 0009/);

    // F9: Corrupt state.json returns 500 with RUN_STATE_CORRUPT, while missing run returns 404
    const corruptRunId = "run-srv-corrupt-002";
    const corruptDir = store.createRunDir(corruptRunId);
    writeFileSync(join(corruptDir, "state.json"), "{ broken json", "utf8");
    const corruptRes = await fetch(`${info.url}/api/runs/${corruptRunId}`);
    assert.equal(corruptRes.status, 500);
    const corruptBody = (await corruptRes.json()) as { ok: boolean; code?: string; error: string };
    assert.equal(corruptBody.ok, false);
    assert.equal(corruptBody.code, "RUN_STATE_CORRUPT");
    assert.match(corruptBody.error, /Corrupted run state/);

    const missingRes = await fetch(`${info.url}/api/runs/run-does-not-exist-999`);
    assert.equal(missingRes.status, 404);
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
