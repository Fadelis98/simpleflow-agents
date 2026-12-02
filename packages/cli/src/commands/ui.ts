import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { resolve } from "node:path";
import {
  formatHttpOrigin,
  isLoopbackHost,
  type CliEnvelope,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { resolveServerEntry, resolveWebDistDir } from "./env-probe.js";

function openBrowserUrl(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(cmd, args, {
    stdio: "ignore",
    detached: true,
  });
  child.on("error", () => {
    console.error(`[SIMPLEFLOW][WARN] Could not auto-open browser via '${cmd}'. Open manually: ${url}`);
  });
  child.unref();
}

function resolveBrowserUrl(host: string, port: number): string {
  const trimmed = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (trimmed === "0.0.0.0" || trimmed === "::" || trimmed === "0:0:0:0:0:0:0:0") {
    return formatHttpOrigin("127.0.0.1", port);
  }
  return formatHttpOrigin(host, port);
}

function signalExitCode(signal: NodeJS.Signals): number {
  const signals = osConstants.signals as Record<string, number>;
  const num = signals[signal];
  return typeof num === "number" ? 128 + num : 1;
}

export async function handleUi(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const host = getStringFlag(parsed.flags, "host") ?? process.env.HOST ?? "127.0.0.1";
  const rawPort = (getStringFlag(parsed.flags, "port") ?? process.env.PORT ?? "4310").trim();
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid port '${rawPort}'. Provide an integer between 0 and 65535.`);
  }
  const port = Number.parseInt(rawPort, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid port '${rawPort}'. Provide an integer between 0 and 65535.`);
  }

  const allowNonLoopback = getBoolFlag(parsed.flags, "allow-non-loopback");
  if (!isLoopbackHost(host) && !allowNonLoopback) {
    throw new Error(
      `Refusing to bind SimpleFlow Studio to non-loopback host '${host}' because the local control plane has no authentication. Use a loopback host (127.0.0.1 / localhost / ::1) or pass --allow-non-loopback if you understand the risk.`
    );
  }

  const openBrowser = getBoolFlag(parsed.flags, "open");
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const serverEntry = resolveServerEntry();
  const webDistDir = resolveWebDistDir();
  const url = formatHttpOrigin(host, port);
  const browserUrl = resolveBrowserUrl(host, port);

  if (!serverEntry) {
    throw new Error(
      "SimpleFlow server entrypoint was not found. Run `pnpm run build` in the repository or ensure `simpleflow-server` is on PATH."
    );
  }

  const warnings: string[] = [];
  if (!webDistDir) {
    warnings.push("Web Studio dist bundle was not found; API routes will still be served.");
  }
  if (!isLoopbackHost(host) && allowNonLoopback) {
    warnings.push(
      `SECURITY WARNING: Binding unauthenticated SimpleFlow control plane to non-loopback host '${host}'. Any reachable network client can mutate workspaces, config, flows, lenses, and start agent runs.`
    );
  }
  if (openBrowser && port === 0) {
    warnings.push("--open is skipped when --port 0 (ephemeral port); check server log for bound URL.");
  }

  if (dryRun) {
    return {
      exitCode: 0,
      envelope: {
        ok: true,
        data: {
          dryRun: true,
          cwd,
          host,
          port,
          url,
          browserUrl,
          allowNonLoopback,
          openBrowser,
          serverEntry,
          webDistDir: webDistDir ?? null,
          warnings,
        },
      },
      humanText: [
        `[SIMPLEFLOW][DRY-RUN] Would start SimpleFlow Studio & Control Server`,
        `  URL:          ${url}`,
        `  Workspace:    ${cwd}`,
        `  Server Entry: ${serverEntry}`,
        `  Web Dist:     ${webDistDir ?? "(not built)"}`,
        ...warnings.map((w) => `  ! ${w}`),
      ].join("\n"),
    };
  }

  for (const w of warnings) {
    console.error(`[SIMPLEFLOW][WARN] ${w}`);
  }

  const isJsEntry = serverEntry.endsWith(".js") || serverEntry.endsWith(".mjs");
  const spawnCmd = isJsEntry ? process.execPath : serverEntry;
  const spawnArgs = [
    ...(isJsEntry ? [serverEntry] : []),
    "--cwd",
    cwd,
    "--host",
    host,
    "--port",
    String(port),
    ...(allowNonLoopback ? ["--allow-non-loopback"] : []),
  ];

  const result = await new Promise<{ exitCode: number; signal?: NodeJS.Signals; cleanStop: boolean }>(
    (resolveExit, rejectExit) => {
      const child = spawn(spawnCmd, spawnArgs, {
        cwd,
        stdio: "inherit",
        env: process.env,
      });

      if (openBrowser && port > 0) {
        const timer = setTimeout(() => openBrowserUrl(browserUrl), 600);
        timer.unref();
      }

      let forwardedSignal: NodeJS.Signals | undefined;
      const forwardSignal = (signal: NodeJS.Signals) => {
        forwardedSignal = signal;
        if (!child.killed) {
          child.kill(signal);
        }
      };
      process.on("SIGINT", forwardSignal);
      process.on("SIGTERM", forwardSignal);

      child.once("error", (err) => {
        process.off("SIGINT", forwardSignal);
        process.off("SIGTERM", forwardSignal);
        rejectExit(err);
      });

      child.once("exit", (code, signal) => {
        process.off("SIGINT", forwardSignal);
        process.off("SIGTERM", forwardSignal);
        if (signal) {
          const cleanStop = forwardedSignal === signal;
          resolveExit({
            exitCode: cleanStop ? 0 : signalExitCode(signal),
            signal,
            cleanStop,
          });
          return;
        }
        resolveExit({ exitCode: code ?? 1, cleanStop: code === 0 });
      });
    }
  );

  const ok = result.exitCode === 0;
  const errorMsg = ok
    ? undefined
    : result.signal
      ? `SimpleFlow server terminated unexpectedly by signal ${result.signal} (exit ${result.exitCode}).`
      : `SimpleFlow server exited with code ${result.exitCode}.`;

  return {
    exitCode: result.exitCode,
    envelope: {
      ok,
      error: errorMsg,
      data: {
        cwd,
        host,
        port,
        url,
        serverEntry,
        exitCode: result.exitCode,
        signal: result.signal ?? null,
      },
    },
    humanText: errorMsg ? `[SIMPLEFLOW][ERROR] ${errorMsg}` : "",
  };
}
