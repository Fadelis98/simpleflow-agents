import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  RunIndexEntrySchema,
  WorkspacesRegistrySchema,
  type RunIndexEntry,
  type RunState,
  type WorkspaceRecord,
} from "../contracts/index.js";
import { RunStore } from "./run-store.js";

export interface GlobalRegistryOptions {
  homeDir?: string;
}

export function resolveSimpleFlowHome(override?: string): string {
  if (override && override.trim()) return resolve(override);
  if (process.env.SIMPLEFLOW_HOME && process.env.SIMPLEFLOW_HOME.trim()) {
    return resolve(process.env.SIMPLEFLOW_HOME);
  }
  return join(homedir(), ".simpleflow");
}

export function canonicalizeWorkspacePath(rawPath: string): string {
  const abs = resolve(rawPath);
  if (!existsSync(abs)) {
    throw new Error(`Workspace path does not exist: ${abs}`);
  }
  const st = statSync(abs);
  if (!st.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${abs}`);
  }
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export function deriveWorkspaceId(workspacePath: string): string {
  let canonical = resolve(workspacePath);
  try {
    if (existsSync(canonical)) canonical = realpathSync(canonical);
  } catch {
    // Keep resolved path when path is unavailable
  }
  const slug = basename(canonical)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "") || "workspace";
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
  return `${slug}-${hash}`;
}

export function resolveDefaultRunsDir(cwd: string, explicitRunsDir?: string): string {
  if (explicitRunsDir) return resolve(explicitRunsDir);
  if (process.env.SIMPLEFLOW_RUNS_DIR && process.env.SIMPLEFLOW_RUNS_DIR.trim()) {
    return join(resolve(process.env.SIMPLEFLOW_RUNS_DIR), deriveWorkspaceId(cwd));
  }
  return join(resolve(cwd), ".simpleflow", "runs");
}

function withFileLock<T>(lockDir: string, fn: () => T): T {
  mkdirSync(resolve(lockDir, ".."), { recursive: true });
  let acquired = false;
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      mkdirSync(lockDir);
      acquired = true;
      break;
    } catch {
      // Check for stale lock (>15s)
      try {
        const st = statSync(lockDir);
        if (Date.now() - st.mtimeMs > 15_000) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // Lock released concurrently
      }
      const until = Date.now() + 15;
      while (Date.now() < until) {
        // Brief sync spin for short cross-process critical section
      }
    }
  }
  if (!acquired) {
    throw new Error(`Timed out acquiring registry lock at ${lockDir}.`);
  }
  try {
    return fn();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

function workspacesFilePath(homeDir?: string): string {
  return join(resolveSimpleFlowHome(homeDir), "workspaces.json");
}

function runsIndexFilePath(homeDir?: string): string {
  return join(resolveSimpleFlowHome(homeDir), "runs-index.jsonl");
}

function readWorkspacesRaw(file: string): WorkspaceRecord[] {
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  return WorkspacesRegistrySchema.parse(raw).workspaces;
}

function writeWorkspacesAtomic(file: string, workspaces: WorkspaceRecord[]): void {
  const dir = resolve(file, "..");
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(
    tmp,
    JSON.stringify({ version: 1, workspaces }, null, 2) + "\n",
    "utf8"
  );
  renameSync(tmp, file);
}

export function listWorkspacesDetailed(opts?: GlobalRegistryOptions): {
  workspaces: WorkspaceRecord[];
  warnings: string[];
} {
  const file = workspacesFilePath(opts?.homeDir);
  try {
    const items = readWorkspacesRaw(file);
    return {
      workspaces: items.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)),
      warnings: [],
    };
  } catch (err) {
    return {
      workspaces: [],
      warnings: [
        `Failed to parse workspace registry '${file}': ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }
}

export function listWorkspaces(opts?: GlobalRegistryOptions): WorkspaceRecord[] {
  return listWorkspacesDetailed(opts).workspaces;
}

export function registerWorkspace(
  workspacePath: string,
  opts?: GlobalRegistryOptions & { name?: string }
): WorkspaceRecord {
  const canonical = canonicalizeWorkspacePath(workspacePath);
  const id = deriveWorkspaceId(canonical);
  const name = opts?.name?.trim() || basename(canonical) || id;
  const now = new Date().toISOString();
  const home = resolveSimpleFlowHome(opts?.homeDir);
  const file = join(home, "workspaces.json");
  const lockDir = join(home, ".workspaces.lock");

  return withFileLock(lockDir, () => {
    const existing = existsSync(file) ? readWorkspacesRaw(file) : [];
    const byId = new Map<string, WorkspaceRecord>(existing.map((w) => [w.id, w]));
    const prev = byId.get(id);
    const next: WorkspaceRecord = {
      id,
      path: canonical,
      name: opts?.name?.trim() || prev?.name || name,
      lastUsedAt: now,
    };
    byId.set(id, next);
    writeWorkspacesAtomic(file, [...byId.values()]);
    return next;
  });
}

export function unregisterWorkspace(workspaceId: string, opts?: GlobalRegistryOptions): boolean {
  const home = resolveSimpleFlowHome(opts?.homeDir);
  const file = join(home, "workspaces.json");
  const lockDir = join(home, ".workspaces.lock");
  if (!existsSync(file)) return false;

  return withFileLock(lockDir, () => {
    const existing = readWorkspacesRaw(file);
    const filtered = existing.filter((w) => w.id !== workspaceId);
    if (filtered.length === existing.length) return false;
    writeWorkspacesAtomic(file, filtered);
    return true;
  });
}

export function appendRunIndexEntry(
  entry: Omit<RunIndexEntry, "workspaceId"> & { workspaceId?: string },
  opts?: GlobalRegistryOptions
): void {
  const home = resolveSimpleFlowHome(opts?.homeDir);
  mkdirSync(home, { recursive: true });
  const parsed = RunIndexEntrySchema.parse({
    ...entry,
    workspaceId: entry.workspaceId ?? deriveWorkspaceId(entry.cwd),
  });
  appendFileSync(runsIndexFilePath(home), JSON.stringify(parsed) + "\n", "utf8");
}

export function readRunsIndex(opts?: GlobalRegistryOptions): {
  entries: RunIndexEntry[];
  warnings: string[];
} {
  const file = runsIndexFilePath(opts?.homeDir);
  if (!existsSync(file)) return { entries: [], warnings: [] };

  const content = readFileSync(file, "utf8");
  const lines = content.split("\n");
  // Ignore incomplete trailing line without newline if concurrent write in progress
  const completeCount = content.endsWith("\n") ? lines.length - 1 : Math.max(0, lines.length - 1);
  const byRunId = new Map<string, RunIndexEntry>();
  const warnings: string[] = [];

  for (let i = 0; i < completeCount; i += 1) {
    const rawLine = lines[i]?.trim();
    if (!rawLine) continue;
    try {
      const entry = RunIndexEntrySchema.parse(JSON.parse(rawLine) as unknown);
      const stateExists = existsSync(join(entry.runsDir, entry.runId, "state.json"));
      byRunId.set(entry.runId, { ...entry, stale: !stateExists || undefined });
    } catch (err) {
      warnings.push(`Malformed runs-index line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const entries = [...byRunId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { entries, warnings };
}

export interface LocatedRun {
  runId: string;
  cwd: string;
  runsDir: string;
  workspaceId: string;
  store: RunStore;
}

export function locateRun(
  runId: string,
  opts?: GlobalRegistryOptions & { cwd?: string; runsDir?: string }
): LocatedRun {
  const candidates: Array<{ cwd: string; runsDir: string }> = [];
  const seenRunsDirs = new Set<string>();
  const addCandidate = (cwd: string, runsDir: string) => {
    const key = resolve(runsDir);
    if (seenRunsDirs.has(key)) return;
    seenRunsDirs.add(key);
    candidates.push({ cwd: resolve(cwd), runsDir: key });
  };

  if (opts?.runsDir) {
    addCandidate(opts.cwd ?? process.cwd(), opts.runsDir);
  }
  if (opts?.cwd) {
    addCandidate(opts.cwd, resolveDefaultRunsDir(opts.cwd));
    addCandidate(opts.cwd, join(resolve(opts.cwd), ".simpleflow", "runs"));
  }

  const { entries } = readRunsIndex(opts);
  const indexed = entries.find((e) => e.runId === runId && !e.stale);
  if (indexed) {
    addCandidate(indexed.cwd, indexed.runsDir);
  }

  for (const ws of listWorkspaces(opts)) {
    addCandidate(ws.path, resolveDefaultRunsDir(ws.path));
    addCandidate(ws.path, join(ws.path, ".simpleflow", "runs"));
  }

  for (const cand of candidates) {
    const store = new RunStore(cand.cwd, cand.runsDir);
    const stateFile = join(store.runDir(runId), "state.json");
    if (existsSync(stateFile)) {
      const state = store.loadState(runId);
      return {
        runId,
        cwd: state.cwd,
        runsDir: cand.runsDir,
        workspaceId: deriveWorkspaceId(state.cwd),
        store,
      };
    }
  }

  throw new Error(`Run '${runId}' not found across active workspace or registered workspaces.`);
}

export function listAggregatedRunsDetailed(
  opts?: GlobalRegistryOptions & { scope?: "all" | "workspace"; cwd?: string; runsDir?: string }
): {
  runs: Array<RunState & { workspaceId: string; runsDir: string }>;
  warnings: string[];
} {
  const scope = opts?.scope ?? "workspace";
  const byRunId = new Map<string, RunState & { workspaceId: string; runsDir: string }>();
  const warnings: string[] = [];
  const scannedDirs = new Set<string>();

  const ingestStore = (cwd: string, runsDir: string) => {
    const normalizedRunsDir = resolve(runsDir);
    if (scannedDirs.has(normalizedRunsDir)) return;
    scannedDirs.add(normalizedRunsDir);
    const store = new RunStore(cwd, normalizedRunsDir);
    const listed = store.listRunsDetailed();
    warnings.push(...listed.warnings);
    for (const state of listed.runs) {
      const existing = byRunId.get(state.runId);
      if (!existing || state.updatedAt > existing.updatedAt) {
        byRunId.set(state.runId, {
          ...state,
          workspaceId: deriveWorkspaceId(state.cwd),
          runsDir: store.runsDir,
        });
      }
    }
  };

  if (scope === "workspace") {
    const targetCwd = opts?.cwd ?? process.cwd();
    ingestStore(targetCwd, resolveDefaultRunsDir(targetCwd, opts?.runsDir));
  } else {
    if (opts?.cwd) {
      ingestStore(opts.cwd, resolveDefaultRunsDir(opts.cwd, opts?.runsDir));
    }
    const wsRes = listWorkspacesDetailed(opts);
    warnings.push(...wsRes.warnings);
    for (const ws of wsRes.workspaces) {
      if (!existsSync(ws.path)) {
        warnings.push(`Registered workspace '${ws.name}' (${ws.id}) path not found: ${ws.path}`);
        continue;
      }
      ingestStore(ws.path, resolveDefaultRunsDir(ws.path));
      const localDefault = join(ws.path, ".simpleflow", "runs");
      if (resolve(localDefault) !== resolve(resolveDefaultRunsDir(ws.path))) {
        ingestStore(ws.path, localDefault);
      }
    }
    const idxRes = readRunsIndex(opts);
    warnings.push(...idxRes.warnings);
    for (const entry of idxRes.entries) {
      if (entry.stale || byRunId.has(entry.runId)) continue;
      try {
        const store = new RunStore(entry.cwd, entry.runsDir);
        const state = store.loadState(entry.runId);
        byRunId.set(state.runId, {
          ...state,
          workspaceId: entry.workspaceId ?? deriveWorkspaceId(state.cwd),
          runsDir: store.runsDir,
        });
      } catch (err) {
        warnings.push(
          `Skipped unreadable indexed run '${entry.runId}': ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  return {
    runs: [...byRunId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    warnings,
  };
}

export function listAggregatedRuns(
  opts?: GlobalRegistryOptions & { scope?: "all" | "workspace"; cwd?: string; runsDir?: string }
): Array<RunState & { workspaceId: string; runsDir: string }> {
  return listAggregatedRunsDetailed(opts).runs;
}
