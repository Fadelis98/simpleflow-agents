import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  bundleFlowWithLenses,
  formatFlowScript,
  loadFlowByRef,
  loadLenses,
  loadLensesForFlow,
  type CliEnvelope,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";

export function handleExport(
  parsed: ParsedArgs
): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const lensRef = getStringFlag(parsed.flags, "lens");
  const flowFlag = getStringFlag(parsed.flags, "flow");
  const positionalFlow = parsed.positionals[0];
  const outFlag = getStringFlag(parsed.flags, "out");
  const bundleLenses = getBoolFlag(parsed.flags, "bundle-lenses");

  if (lensRef && (flowFlag || positionalFlow)) {
    throw new Error("Specify either '--lens <id>' or '--flow <name|path>', not both.");
  }
  if (lensRef && bundleLenses) {
    throw new Error("'--bundle-lenses' cannot be combined with '--lens <id>'.");
  }
  if (flowFlag && positionalFlow) {
    throw new Error("Specify flow either via '--flow <name|path>' or as a positional argument, not both.");
  }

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

  const flowRef = flowFlag ?? positionalFlow;
  if (!flowRef) {
    throw new Error("Missing '--flow <name|path>' or '--lens <id>' for 'export' command.");
  }

  const flow = loadFlowByRef(flowRef, { cwd });
  const script = bundleLenses
    ? bundleFlowWithLenses(flow, loadLensesForFlow(flow, { cwd }))
    : (flow.rawScript ?? formatFlowScript(flow));
  const usesExternalPackResources = /\{\{\s*pack\.resources\s*\}\}/.test(script);
  const notes =
    bundleLenses && usesExternalPackResources
      ? ["Note: --bundle-lenses inlines referenced lenses, while {{pack.resources}} scripts remain external pack assets."]
      : [];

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
        ...(notes.length > 0 ? { notes } : {}),
        outPath,
        script,
      },
    },
    humanText: outPath
      ? `[SIMPLEFLOW][EXPORT] Wrote ${flow.id} to ${outPath}${notes.length > 0 ? `\n${notes.join("\n")}` : ""}`
      : script,
  };
}
