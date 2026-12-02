import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveEffectiveAccess, type Flow, type StepOverride } from "../contracts/index.js";
import type { RunStore } from "./run-store.js";

const LOCK_FILENAME = ".active-write.lock";

export interface ActiveWorkspaceWriteLock {
  runId: string;
  pid: number;
  cwd: string;
  startedAt: string;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but belongs to another user
    return code === "EPERM";
  }
}

export function flowHasWriteNodes(flow: Flow, stepOverrides?: Record<string, StepOverride>): boolean {
  return flow.nodes.some((node) => {
    if (node.kind === "gate") return false;
    try {
      return resolveEffectiveAccess(node, stepOverrides?.[node.id]) === "write";
    } catch {
      return false;
    }
  });
}

function lockPathForStore(store: RunStore): string {
  return join(store.runsDir, LOCK_FILENAME);
}

export function readActiveWriteLock(store: RunStore): ActiveWorkspaceWriteLock | undefined {
  const file = lockPathForStore(store);
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ActiveWorkspaceWriteLock>;
    if (typeof parsed.runId === "string" && typeof parsed.pid === "number" && typeof parsed.cwd === "string") {
      return {
        runId: parsed.runId,
        pid: parsed.pid,
        cwd: parsed.cwd,
        startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      };
    }
  } catch {
    // Corrupted lock file; treat as stale
  }
  return undefined;
}

function formatWriteConflictError(cwd: string, active: ActiveWorkspaceWriteLock): Error {
  return new Error(
    `Workspace '${cwd}' already has an active write-capable run '${active.runId}' (pid=${active.pid}). Running concurrent flows in the same working tree risks clobbering edits or tripping Readonly guards. Create an isolated git worktree (e.g. 'git worktree add ../wt-<task> -b <branch>') and pass '--cwd <worktree>' for parallel runs.`
  );
}

export function assertNoActiveWorkspaceWrite(store: RunStore, cwd: string, currentRunId?: string): void {
  const existing = readActiveWriteLock(store);
  if (!existing) return;
  if (currentRunId && existing.runId === currentRunId) return;
  if (!isProcessAlive(existing.pid)) {
    try {
      rmSync(lockPathForStore(store), { force: true });
    } catch {
      // ignore race on stale cleanup
    }
    return;
  }
  throw formatWriteConflictError(resolve(cwd), existing);
}

export function acquireWorkspaceWriteLock(store: RunStore, cwd: string, runId: string): () => void {
  mkdirSync(store.runsDir, { recursive: true });
  const file = lockPathForStore(store);
  const payload: ActiveWorkspaceWriteLock = {
    runId,
    pid: process.pid,
    cwd: resolve(cwd),
    startedAt: new Date().toISOString(),
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    assertNoActiveWorkspaceWrite(store, cwd, runId);
    try {
      writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
      return () => {
        const current = readActiveWriteLock(store);
        if (current && current.runId === runId && current.pid === process.pid) {
          try {
            rmSync(file, { force: true });
          } catch {
            // best-effort unlock
          }
        }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw err;
    }
  }

  const existing = readActiveWriteLock(store);
  if (existing && isProcessAlive(existing.pid)) {
    throw formatWriteConflictError(resolve(cwd), existing);
  }
  throw new Error(`Failed to acquire workspace write lock at '${file}'.`);
}

export async function withWorkspaceWriteGuard<T>(opts: {
  store: RunStore;
  cwd: string;
  flow: Flow;
  runId: string;
  stepOverrides?: Record<string, StepOverride>;
  fn: () => Promise<T>;
}): Promise<T> {
  const { store, cwd, flow, runId, stepOverrides, fn } = opts;
  assertNoActiveWorkspaceWrite(store, cwd, runId);
  const release = flowHasWriteNodes(flow, stepOverrides)
    ? acquireWorkspaceWriteLock(store, cwd, runId)
    : undefined;
  try {
    return await fn();
  } finally {
    release?.();
  }
}
