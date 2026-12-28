import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatFlowScript, parseFlowScript, type CliEnvelope } from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";

export function handleFormat(
  parsed: ParsedArgs
): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const positionalTarget = parsed.positionals[0];
  const flowFlag = getStringFlag(parsed.flags, "flow");
  if (positionalTarget && flowFlag) {
    throw new Error("Specify target either as '<path.sf>' or via '--flow <path.sf>', not both.");
  }
  const target = positionalTarget ?? flowFlag;
  if (!target) {
    throw new Error(
      "Missing <path.sf> argument. Usage: simpleflow format <path.sf> [--group | --ungroup] [--write]"
    );
  }
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const filePath = resolve(cwd, target);
  const write = getBoolFlag(parsed.flags, "write");
  const groupFlag = getBoolFlag(parsed.flags, "group");
  const ungroupFlag = getBoolFlag(parsed.flags, "ungroup");
  if (groupFlag && ungroupFlag) {
    throw new Error("Cannot combine --group and --ungroup in the same format command.");
  }
  const groupMode = groupFlag ? "group" : ungroupFlag ? "ungroup" : "preserve";

  const raw = readFileSync(filePath, "utf8");
  const parsedFlow = parseFlowScript(raw);
  const formatted = formatFlowScript(parsedFlow, { groupMode });

  if (write) {
    writeFileSync(filePath, formatted, "utf8");
  }

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      data: {
        flowId: parsedFlow.id,
        filePath,
        groupMode,
        written: write,
        script: formatted,
      },
    },
    humanText: write ? `[SIMPLEFLOW][FORMAT] Updated ${filePath}` : formatted,
  };
}
