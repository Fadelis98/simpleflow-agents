import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import {
  formatHttpOrigin,
  isLoopbackHost,
  LegacyFlowSnapshotError,
  resolveWebDistDir,
  RunStateCorruptError,
} from "@simpleflow/core";
import { RunEventBus } from "./event-bus.js";
import { applyCors, HttpError, sendError } from "./http-utils.js";
import { handleAssetRoute } from "./routes/assets.js";
import { handleRunRoute } from "./routes/runs.js";
import { handleWorkspaceRoute, resolveRegisteredWorkspaceCwd } from "./routes/workspaces.js";
import { RunStreamManager } from "./run-stream.js";
import { tryServeStatic } from "./static-assets.js";

export interface SimpleFlowServerOptions {
  cwd: string;
  presetsDir?: string;
  webDistDir?: string;
  host?: string;
  port?: number;
  allowNonLoopback?: boolean;
}

export interface SimpleFlowServerInstance {
  server: Server;
  bus: RunEventBus;
  cwd: string;
  start(): Promise<{ host: string; port: number; url: string }>;
  stop(): Promise<void>;
}

export function createSimpleFlowServer(opts: SimpleFlowServerOptions): SimpleFlowServerInstance {
  const cwd = resolve(opts.cwd);
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 4310;
  if (!isLoopbackHost(host) && !opts.allowNonLoopback) {
    throw new Error(
      `Refusing to bind SimpleFlow server to non-loopback host '${host}' because the local control plane has no authentication. Use a loopback host (127.0.0.1 / localhost / ::1) or pass --allow-non-loopback if you understand the risk.`
    );
  }
  const webDistDir = resolveWebDistDir({ override: opts.webDistDir });
  const bus = new RunEventBus();
  const streamManager = new RunStreamManager();
  const activeTasks = new Map<string, Promise<unknown>>();
  const inFlightGates = new Set<string>();

  const server = createServer(async (req, res) => {
    applyCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", formatHttpOrigin(host, port));
    const pathname = url.pathname;

    try {
      if (pathname.startsWith("/api/")) {
        const handledWorkspaces = await handleWorkspaceRoute(method, pathname, req, res, {
          defaultCwd: cwd,
        });
        if (handledWorkspaces) return;

        const wsParam = url.searchParams.get("workspaceId");
        const scopeParam = url.searchParams.get("scope");
        const resolvedWs = resolveRegisteredWorkspaceCwd(wsParam, cwd);

        const handledAssets = await handleAssetRoute(method, pathname, req, res, {
          cwd: resolvedWs.cwd,
          workspaceId: resolvedWs.workspaceId,
          scope: scopeParam === "global" ? "global" : "project",
          presetsDir: opts.presetsDir,
        });
        if (handledAssets) return;

        const handledRuns = await handleRunRoute(method, pathname, req, res, {
          cwd: resolvedWs.cwd,
          defaultCwd: cwd,
          workspaceId: resolvedWs.workspaceId,
          explicitWorkspaceId: wsParam ? resolvedWs.workspaceId : undefined,
          runScope: scopeParam === "all" ? "all" : "workspace",
          presetsDir: opts.presetsDir,
          bus,
          streamManager,
          activeTasks,
          inFlightGates,
        });
        if (handledRuns) return;

        sendError(res, 404, `API route not found: ${method} ${pathname}`);
        return;
      }

      if (method === "GET" && tryServeStatic(webDistDir, pathname, res)) {
        return;
      }

      sendError(res, 404, `Not found: ${pathname}`);
    } catch (err) {
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message, err.code);
        return;
      }
      if (err instanceof LegacyFlowSnapshotError) {
        sendError(res, 422, err.message, err.code);
        return;
      }
      if (err instanceof RunStateCorruptError) {
        sendError(res, 500, err.message, err.code);
        return;
      }
      sendError(res, 500, err instanceof Error ? err.message : String(err));
    }
  });

  return {
    server,
    bus,
    cwd,
    start() {
      return new Promise((resolveStart, rejectStart) => {
        server.once("error", rejectStart);
        server.listen(port, host, () => {
          server.removeListener("error", rejectStart);
          const addr = server.address();
          const boundPort = typeof addr === "object" && addr ? addr.port : port;
          if (!isLoopbackHost(host)) {
            console.error(
              `[SIMPLEFLOW][SECURITY WARN] Control server is bound to non-loopback host '${host}' (${formatHttpOrigin(host, boundPort)}) WITHOUT authentication. Any reachable network client can mutate workspaces, config, flows, lenses, and trigger agent runs.`
            );
          }
          resolveStart({
            host,
            port: boundPort,
            url: formatHttpOrigin(host, boundPort),
          });
        });
      });
    },
    async stop() {
      await Promise.allSettled([...activeTasks.values()]);
      streamManager.closeAll();
      bus.closeAll();
      await new Promise<void>((resolveStop, rejectStop) => {
        server.close((err) => (err ? rejectStop(err) : resolveStop()));
      });
    },
  };
}
