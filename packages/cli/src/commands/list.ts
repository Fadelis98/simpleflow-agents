import { resolve } from "node:path";
import {
  loadFlows,
  loadLenses,
  RunStore,
  type CliEnvelope,
} from "@simpleflow/core";
import { getStringFlag, type ParsedArgs } from "../args.js";

export function handleList(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const packFilter = getStringFlag(parsed.flags, "pack");
  const scope = parsed.positionals[0] ?? "all";
  if (!["all", "flows", "lenses", "runs"].includes(scope)) {
    throw new Error(`Invalid list target '${scope}'. Use one of: flows, lenses, runs, all.`);
  }
  if (scope === "runs" && packFilter !== undefined) {
    throw new Error("Option '--pack' cannot be used with 'simpleflow list runs'.");
  }

  const allFlows = scope === "all" || scope === "flows" ? loadFlows({ cwd }) : undefined;
  const allLenses = scope === "all" || scope === "lenses" ? loadLenses({ cwd }) : undefined;
  const flows = packFilter ? allFlows?.filter((f) => f.pack === packFilter) : allFlows;
  const lenses = packFilter ? allLenses?.filter((l) => l.pack === packFilter) : allLenses;
  const runs = scope === "all" || scope === "runs" ? new RunStore(cwd).listRuns() : undefined;

  const formatScope = (source?: string, pack?: string) =>
    pack ? `${source ?? "preset"}:${pack}` : (source ?? "preset");

  const lines: string[] = [];
  if (flows) {
    lines.push(`Flows (${flows.length}):`);
    for (const f of flows) lines.push(`  - ${f.id} [${formatScope(f.source, f.pack)}]: ${f.name}`);
  }
  if (lenses) {
    lines.push(`Lenses (${lenses.length}):`);
    for (const l of lenses) {
      const desc = l.description ? ` — ${l.description}` : "";
      lines.push(`  - ${l.id} [${formatScope(l.source, l.pack)}] (${l.tags.join(", ")})${desc}`);
    }
  }
  if (runs) {
    lines.push(`Runs (${runs.length}):`);
    for (const r of runs) lines.push(`  - ${r.runId} [${r.status}] flow=${r.flowId} updated=${r.updatedAt}`);
  }

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      data: {
        flows: flows?.map((f) => ({ id: f.id, name: f.name, source: f.source, ...(f.pack ? { pack: f.pack } : {}), description: f.description })),
        lenses: lenses?.map((l) => ({
          id: l.id,
          name: l.name,
          tags: l.tags,
          description: l.description,
          ...(l.i18n ? { i18n: l.i18n } : {}),
          source: l.source,
          ...(l.pack ? { pack: l.pack } : {}),
        })),
        runs: runs?.map((r) => ({ runId: r.runId, flowId: r.flowId, status: r.status, updatedAt: r.updatedAt })),
      },
    },
    humanText: lines.join("\n"),
  };
}
