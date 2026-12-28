#!/usr/bin/env node
import { resolve } from "node:path";
import { createSimpleFlowServer } from "./app.js";

function parseServerArgs(argv: string[]): {
  cwd?: string;
  host?: string;
  port?: string;
  allowNonLoopback: boolean;
  help: boolean;
} {
  let cwd: string | undefined;
  let host: string | undefined;
  let port: string | undefined;
  let allowNonLoopback = false;
  let help = false;

  const valueFlags = new Set(["cwd", "host", "port"]);
  const boolFlags = new Set(["allow-non-loopback", "help"]);

  let i = 0;
  while (i < argv.length) {
    const token = argv[i]!;
    if (token === "-h" || token === "--help") {
      help = true;
      i += 1;
      continue;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      const key = eqIdx > 2 ? token.slice(2, eqIdx) : token.slice(2);
      const inlineVal = eqIdx > 2 ? token.slice(eqIdx + 1) : undefined;
      if (boolFlags.has(key)) {
        const val = inlineVal === undefined ? true : inlineVal === "true" ? true : inlineVal === "false" ? false : undefined;
        if (val === undefined) {
          throw new Error(`Invalid boolean value '${inlineVal}' for option '--${key}'. Expected 'true' or 'false'.`);
        }
        if (key === "allow-non-loopback") allowNonLoopback = val;
        if (key === "help") help = val;
        i += 1;
        continue;
      }
      if (valueFlags.has(key)) {
        const next = inlineVal !== undefined ? inlineVal : argv[i + 1];
        if (next === undefined || (inlineVal === undefined && next.startsWith("--"))) {
          throw new Error(`Option '--${key}' requires a value.`);
        }
        if (key === "cwd") cwd = next;
        if (key === "host") host = next;
        if (key === "port") port = next;
        i += inlineVal !== undefined ? 1 : 2;
        continue;
      }
      throw new Error(`Unknown option '${key ? `--${key}` : token}'. Usage: simpleflow-server [--cwd <dir>] [--host <addr>] [--port <num>] [--allow-non-loopback]`);
    }
    throw new Error(`Unexpected argument '${token}'. Usage: simpleflow-server [--cwd <dir>] [--host <addr>] [--port <num>] [--allow-non-loopback]`);
  }

  return { cwd, host, port, allowNonLoopback, help };
}

let parsed;
try {
  parsed = parseServerArgs(process.argv.slice(2));
} catch (err: unknown) {
  console.error(`[SIMPLEFLOW][SERVER][ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

if (parsed.help) {
  console.log("Usage: simpleflow-server [--cwd <dir>] [--host <addr>] [--port <num>] [--allow-non-loopback]");
  process.exit(0);
}

const cwd = resolve(parsed.cwd ?? process.env.SIMPLEFLOW_CWD ?? process.cwd());
const host = parsed.host ?? process.env.HOST ?? "127.0.0.1";
const rawPort = parsed.port ?? process.env.PORT ?? "4310";
if (!/^\d+$/.test(rawPort)) {
  console.error(`[SIMPLEFLOW][SERVER][ERROR] Invalid port '${rawPort}'. Provide an integer between 0 and 65535.`);
  process.exit(1);
}
const port = Number.parseInt(rawPort, 10);
if (port < 0 || port > 65535) {
  console.error(`[SIMPLEFLOW][SERVER][ERROR] Invalid port '${rawPort}'. Provide an integer between 0 and 65535.`);
  process.exit(1);
}

const instance = createSimpleFlowServer({ cwd, host, port, allowNonLoopback: parsed.allowNonLoopback });
const info = await instance.start();
console.log(`[SIMPLEFLOW][SERVER] Listening at ${info.url} (cwd=${cwd})`);
