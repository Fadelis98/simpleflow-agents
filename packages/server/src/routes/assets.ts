import type { IncomingMessage, ServerResponse } from "node:http";
import {
  bundleFlowWithLenses,
  deleteUserFlow,
  deleteUserLens,
  FlowSchema,
  FlowScriptSyntaxError,
  formatFlowScript,
  LensSchema,
  loadConfig,
  loadFlowByRef,
  loadFlows,
  loadLenses,
  loadLensesForFlow,
  parseFlowScript,
  ProviderRegistry,
  saveConfig,
  saveUserFlow,
  saveUserLens,
  SimpleFlowConfigSchema,
  validateFlowGraph,
  type AssetScope,
  type Flow,
} from "@simpleflow/core";
import { HttpError, readJsonBody, sendJson } from "../http-utils.js";

export interface AssetsContext {
  cwd: string;
  workspaceId?: string;
  scope?: AssetScope;
  presetsDir?: string;
}

function parseFlowSaveBody(raw: unknown): { script?: string; flow?: Flow } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.script === "string") {
    return { script: rec.script };
  }
  if (rec.flow && typeof rec.flow === "object") {
    const parsed = FlowSchema.safeParse(rec.flow);
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    return { flow: parsed.data };
  }
  throw new HttpError(400, "Body must contain either 'script' (string) or 'flow' (object).");
}

export async function handleAssetRoute(
  method: string,
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AssetsContext
): Promise<boolean> {
  if (method === "GET" && pathname === "/api/health") {
    const config = loadConfig(ctx.cwd);
    const registry = new ProviderRegistry(config);
    sendJson(res, 200, {
      ok: true,
      cwd: ctx.cwd,
      workspaceId: ctx.workspaceId,
      providers: registry.list(),
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/flows") {
    const flows = loadFlows({ cwd: ctx.cwd, presetsDir: ctx.presetsDir }).map((f) => ({
      ...f,
      rawScript: f.rawScript ?? formatFlowScript(f),
    }));
    sendJson(res, 200, { ok: true, flows });
    return true;
  }

  if (method === "POST" && pathname === "/api/flows/parse") {
    const raw = await readJsonBody(req);
    const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (typeof rec.script !== "string") {
      throw new HttpError(400, "Body must contain 'script' string.");
    }
    const lenses = loadLenses({ cwd: ctx.cwd, presetsDir: ctx.presetsDir });
    try {
      const flow = parseFlowScript(rec.script);
      const validation = validateFlowGraph(flow, lenses);
      if (!validation.ok) {
        sendJson(res, 200, {
          ok: false,
          flow,
          error: validation.errors.join("; "),
          errors: validation.errors,
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        flow,
        rawScript: formatFlowScript(flow),
      });
      return true;
    } catch (err) {
      if (err instanceof FlowScriptSyntaxError) {
        sendJson(res, 200, {
          ok: false,
          error: err.message,
          line: err.line,
          col: err.col,
        });
        return true;
      }
      sendJson(res, 200, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return true;
    }
  }

  if (method === "POST" && pathname === "/api/flows/export") {
    const raw = await readJsonBody(req);
    const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const bundleLenses = Boolean(rec.bundleLenses);
    let flow: Flow;
    if (typeof rec.script === "string") {
      try {
        flow = parseFlowScript(rec.script);
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
    } else if (typeof rec.flowRef === "string" && rec.flowRef.trim()) {
      try {
        flow = loadFlowByRef(rec.flowRef, { cwd: ctx.cwd, presetsDir: ctx.presetsDir });
      } catch (err) {
        throw new HttpError(404, err instanceof Error ? err.message : String(err));
      }
    } else {
      throw new HttpError(400, "Export requires either 'script' or 'flowRef'.");
    }

    let script: string;
    try {
      const lenses = loadLensesForFlow(flow, { cwd: ctx.cwd, presetsDir: ctx.presetsDir });
      script = bundleLenses
        ? bundleFlowWithLenses(flow, lenses)
        : (flow.rawScript ?? formatFlowScript(flow));
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
    sendJson(res, 200, { ok: true, flowId: flow.id, script });
    return true;
  }

  if (method === "POST" && pathname === "/api/flows") {
    const raw = await readJsonBody(req);
    const body = parseFlowSaveBody(raw);
    const lenses = loadLenses({ cwd: ctx.cwd, presetsDir: ctx.presetsDir });
    try {
      const saved = saveUserFlow(ctx.cwd, body, lenses, { scope: ctx.scope });
      sendJson(res, 201, { ok: true, flow: saved, rawScript: saved.rawScript });
      return true;
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }

  const flowMatch = pathname.match(/^\/api\/flows\/([a-zA-Z0-9_-]+)$/);
  if (method === "PUT" && flowMatch) {
    const targetId = flowMatch[1]!;
    const raw = await readJsonBody(req);
    const body = parseFlowSaveBody(raw);
    const lenses = loadLenses({ cwd: ctx.cwd, presetsDir: ctx.presetsDir });
    try {
      const normalized = body.flow ? { flow: { ...body.flow, id: targetId } } : body;
      if (normalized.script !== undefined) {
        const parsed = parseFlowScript(normalized.script);
        if (parsed.id !== targetId) {
          throw new HttpError(400, `Script flow id '${parsed.id}' does not match URL id '${targetId}'.`);
        }
      }
      const saved = saveUserFlow(ctx.cwd, normalized, lenses, { scope: ctx.scope });
      sendJson(res, 200, { ok: true, flow: saved, rawScript: saved.rawScript });
      return true;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }

  if (method === "DELETE" && flowMatch) {
    const deleted = deleteUserFlow(ctx.cwd, flowMatch[1]!, { scope: ctx.scope });
    if (!deleted) {
      throw new HttpError(404, `User flow '${flowMatch[1]}' not found (preset flows are read-only).`);
    }
    sendJson(res, 200, { ok: true, deleted: true, id: flowMatch[1] });
    return true;
  }

  if (method === "GET" && pathname === "/api/lenses") {
    const lenses = loadLenses({ cwd: ctx.cwd, presetsDir: ctx.presetsDir });
    sendJson(res, 200, { ok: true, lenses });
    return true;
  }

  if (method === "POST" && pathname === "/api/lenses") {
    const raw = await readJsonBody(req);
    const parsed = LensSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    const saved = saveUserLens(ctx.cwd, parsed.data, { scope: ctx.scope });
    sendJson(res, 201, { ok: true, lens: saved });
    return true;
  }

  const lensMatch = pathname.match(/^\/api\/lenses\/([a-zA-Z0-9_-]+)$/);
  if (method === "PUT" && lensMatch) {
    const targetId = lensMatch[1]!;
    const raw = await readJsonBody(req);
    const parsed = LensSchema.safeParse({
      ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}),
      id: targetId,
    });
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    const saved = saveUserLens(ctx.cwd, parsed.data, { scope: ctx.scope });
    sendJson(res, 200, { ok: true, lens: saved });
    return true;
  }

  if (method === "DELETE" && lensMatch) {
    const deleted = deleteUserLens(ctx.cwd, lensMatch[1]!, { scope: ctx.scope });
    if (!deleted) {
      throw new HttpError(404, `User lens '${lensMatch[1]}' not found (preset lenses are read-only).`);
    }
    sendJson(res, 200, { ok: true, deleted: true, id: lensMatch[1] });
    return true;
  }

  if (method === "GET" && pathname === "/api/config") {
    const config = loadConfig(ctx.cwd);
    const providers = new ProviderRegistry(config).list();
    sendJson(res, 200, { ok: true, config, providers });
    return true;
  }

  if (method === "PUT" && pathname === "/api/config") {
    const raw = await readJsonBody(req);
    const parsed = SimpleFlowConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    const saved = saveConfig(ctx.cwd, parsed.data, { scope: ctx.scope });
    const effective = loadConfig(ctx.cwd);
    const providers = new ProviderRegistry(effective).list();
    sendJson(res, 200, { ok: true, config: effective, savedScopeConfig: saved, providers });
    return true;
  }

  return false;
}
