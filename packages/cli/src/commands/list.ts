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
  const scope = parsed.positionals[0] ?? "all";
  if (!["all", "flows", "lenses", "runs"].includes(scope)) {
    throw new Error(`Invalid list target '${scope}'. Use one of: flows, lenses, runs, all.`);
  }

  const flows = scope === "all" || scope === "flows" ? loadFlows({ cwd }) : undefined;
  const lenses = scope === "all" || scope === "lenses" ? loadLenses({ cwd }) : undefined;
  const runs = scope === "all" || scope === "runs" ? new RunStore(cwd).listRuns() : undefined;

  const lines: string[] = [];
  if (flows) {
    lines.push(`Flows (${flows.length}):`);
    for (const f of flows) lines.push(`  - ${f.id} [${f.source ?? "preset"}]: ${f.name}`);
  }
  if (lenses) {
    lines.push(`Lenses (${lenses.length}):`);
    for (const l of lenses) {
      const desc = l.description ? ` — ${l.description}` : "";
      lines.push(`  - ${l.id} [${l.source ?? "preset"}] (${l.tags.join(", ")})${desc}`);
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
        flows: flows?.map((f) => ({ id: f.id, name: f.name, source: f.source, description: f.description })),
        lenses: lenses?.map((l) => ({
          id: l.id,
          name: l.name,
          tags: l.tags,
          description: l.description,
          ...(l.i18n ? { i18n: l.i18n } : {}),
          source: l.source,
        })),
        runs: runs?.map((r) => ({ runId: r.runId, flowId: r.flowId, status: r.status, updatedAt: r.updatedAt })),
      },
    },
    humanText: lines.join("\n"),
  };
}
