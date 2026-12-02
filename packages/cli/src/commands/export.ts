import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  bundleFlowWithLenses,
  formatFlowScript,
  loadFlowByRef,
  loadLenses,
  type CliEnvelope,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";

export function handleExport(
  parsed: ParsedArgs
): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const lensRef = getStringFlag(parsed.flags, "lens");
  const outFlag = getStringFlag(parsed.flags, "out");

  if (lensRef) {
    const lenses = loadLenses({ cwd });
    const found = lenses.find((l) => l.id === lensRef);
    if (!found) {
      const known = lenses.map((l) => l.id).join(", ");
      throw new Error(`Lens '${lensRef}' not found. Available: [${known}].`);
    }
    const yamlText =
      found.filePath ? readFileSync(found.filePath, "utf8") : `${found.id}: ${found.name}\n\n${found.prompt}\n`;
    let outPath: string | undefined;
    if (outFlag) {
      outPath = resolve(cwd, outFlag);
      writeFileSync(outPath, yamlText, "utf8");
    }
    return {
      exitCode: 0,
      envelope: {
        ok: true,
        data: {
          lensId: found.id,
          name: found.name,
          tags: found.tags,
          description: found.description,
          prompt: found.prompt,
          ...(found.i18n ? { i18n: found.i18n } : {}),
          source: found.source,
          outPath,
          yaml: yamlText,
        },
      },
      humanText: outPath ? `[SIMPLEFLOW][EXPORT] Wrote lens ${found.id} to ${outPath}` : yamlText,
    };
  }

  const flowRef = getStringFlag(parsed.flags, "flow") ?? parsed.positionals[0];
  if (!flowRef) {
    throw new Error("Missing '--flow <name|path>' or '--lens <id>' for 'export' command.");
  }

  const bundleLenses = getBoolFlag(parsed.flags, "bundle-lenses");
  const flow = loadFlowByRef(flowRef, { cwd });
  const script = bundleLenses
    ? bundleFlowWithLenses(flow, loadLenses({ cwd }))
    : (flow.rawScript ?? formatFlowScript(flow));

  let outPath: string | undefined;
  if (outFlag) {
    outPath = resolve(cwd, outFlag);
    writeFileSync(outPath, script, "utf8");
  }

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      data: {
        flowId: flow.id,
        bundledLenses: bundleLenses,
        outPath,
        script,
      },
    },
    humanText: outPath ? `[SIMPLEFLOW][EXPORT] Wrote ${flow.id} to ${outPath}` : script,
  };
}
