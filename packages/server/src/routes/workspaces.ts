import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import {
  deriveWorkspaceId,
  listWorkspaces,
  listWorkspacesDetailed,
  registerWorkspace,
  unregisterWorkspace,
  type WorkspaceRecord,
} from "@simpleflow/core";
import { HttpError, readJsonBody, sendJson } from "../http-utils.js";

export interface WorkspacesRouteContext {
  defaultCwd: string;
  homeDir?: string;
}

export function resolveRegisteredWorkspaceCwd(
  workspaceId: string | null | undefined,
  defaultCwd: string,
  homeDir?: string
): { cwd: string; workspaceId: string } {
  const defaultId = deriveWorkspaceId(defaultCwd);
  if (!workspaceId || workspaceId === defaultId) {
    return { cwd: defaultCwd, workspaceId: defaultId };
  }
  const all = listWorkspaces({ homeDir });
  const match = all.find((w) => w.id === workspaceId);
  if (!match) {
    throw new HttpError(
      400,
      `Workspace '${workspaceId}' is not registered. Register it via POST /api/workspaces first.`
    );
  }
  return { cwd: match.path, workspaceId: match.id };
}

export function resolveTargetCwdForLaunch(
  opts: { workspaceId?: string; cwd?: string },
  defaultCwd: string,
  homeDir?: string
): { cwd: string; workspaceId: string } {
  if (opts.workspaceId) {
    return resolveRegisteredWorkspaceCwd(opts.workspaceId, defaultCwd, homeDir);
  }
  if (opts.cwd) {
    const requestedId = deriveWorkspaceId(opts.cwd);
    const defaultId = deriveWorkspaceId(defaultCwd);
    if (requestedId === defaultId) {
      return { cwd: defaultCwd, workspaceId: defaultId };
    }
    const all = listWorkspaces({ homeDir });
    const match = all.find((w) => w.id === requestedId);
    if (!match) {
      throw new HttpError(
        403,
        `Target cwd '${opts.cwd}' is not a registered workspace. Register it via POST /api/workspaces first.`
      );
    }
    return { cwd: match.path, workspaceId: match.id };
  }
  return { cwd: defaultCwd, workspaceId: deriveWorkspaceId(defaultCwd) };
}

export async function handleWorkspaceRoute(
  method: string,
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: WorkspacesRouteContext
): Promise<boolean> {
  if (method === "GET" && pathname === "/api/workspaces") {
    const { workspaces, warnings } = listWorkspacesDetailed({ homeDir: ctx.homeDir });
    const defaultId = deriveWorkspaceId(ctx.defaultCwd);
    const hasDefault = workspaces.some((w) => w.id === defaultId);
    let list: WorkspaceRecord[];
    if (hasDefault) {
      list = workspaces;
    } else if (warnings.length > 0) {
      // Registry file is corrupted; avoid overwriting it and return a read-only fallback entry with warnings
      list = [
        {
          id: defaultId,
          path: ctx.defaultCwd,
          name: basename(ctx.defaultCwd) || defaultId,
          lastUsedAt: new Date().toISOString(),
        },
        ...workspaces,
      ];
    } else {
      list = [registerWorkspace(ctx.defaultCwd, { homeDir: ctx.homeDir }), ...workspaces];
    }
    sendJson(res, 200, { ok: true, defaultWorkspaceId: defaultId, workspaces: list, warnings });
    return true;
  }

  if (method === "POST" && pathname === "/api/workspaces") {
    const raw = await readJsonBody(req);
    const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const pathVal = typeof rec.path === "string" ? rec.path.trim() : "";
    const nameVal = typeof rec.name === "string" ? rec.name.trim() : undefined;
    if (!pathVal) {
      throw new HttpError(400, "Body must contain non-empty 'path' string.");
    }
    try {
      const workspace = registerWorkspace(pathVal, { homeDir: ctx.homeDir, name: nameVal });
      sendJson(res, 201, { ok: true, workspace });
      return true;
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }

  const wsMatch = pathname.match(/^\/api\/workspaces\/([a-zA-Z0-9_-]+)$/);
  if (method === "DELETE" && wsMatch) {
    const targetId = wsMatch[1]!;
    const defaultId = deriveWorkspaceId(ctx.defaultCwd);
    if (targetId === defaultId) {
      throw new HttpError(400, "Cannot unregister the server's active default workspace.");
    }
    const deleted = unregisterWorkspace(targetId, { homeDir: ctx.homeDir });
    if (!deleted) {
      throw new HttpError(404, `Workspace '${targetId}' not found.`);
    }
    sendJson(res, 200, { ok: true, deleted: true, id: targetId });
    return true;
  }

  return false;
}
