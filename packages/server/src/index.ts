#!/usr/bin/env node
import { resolve } from "node:path";
import { createSimpleFlowServer } from "./app.js";

function readArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return undefined;
}

const cwd = resolve(readArg("--cwd") ?? process.env.SIMPLEFLOW_CWD ?? process.cwd());
const host = readArg("--host") ?? process.env.HOST ?? "127.0.0.1";
const rawPort = readArg("--port") ?? process.env.PORT ?? "4310";
if (!/^\d+$/.test(rawPort)) {
  console.error(`[SIMPLEFLOW][SERVER][ERROR] Invalid port '${rawPort}'. Provide an integer between 0 and 65535.`);
  process.exit(1);
}
const port = Number.parseInt(rawPort, 10);
if (port < 0 || port > 65535) {
  console.error(`[SIMPLEFLOW][SERVER][ERROR] Invalid port '${rawPort}'. Provide an integer between 0 and 65535.`);
  process.exit(1);
}
const allowNonLoopback = process.argv.includes("--allow-non-loopback");

const instance = createSimpleFlowServer({ cwd, host, port, allowNonLoopback });
const info = await instance.start();
console.log(`[SIMPLEFLOW][SERVER] Listening at ${info.url} (cwd=${cwd})`);
