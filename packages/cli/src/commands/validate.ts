import { resolve } from "node:path";
import {
  loadConfig,
  loadFlows,
  loadLenses,
  loadLensesForFlow,
  validateFlowDefinition,
  type CliEnvelope,
} from "@simpleflow/core";
import { getStringFlag, type ParsedArgs } from "../args.js";

export function handleValidate(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const lenses = loadLenses({ cwd });
  const flows = loadFlows({ cwd });
  const config = loadConfig(cwd);

  const flowErrors: Array<{ flowId: string; errors: string[] }> = [];
  const flowWarnings: Array<{ flowId: string; warnings: Array<{ code: string; from: string; to: string; message: string }> }> = [];
  for (const flow of flows) {
    const check = validateFlowDefinition(flow, loadLensesForFlow(flow, { cwd }));
    if (!check.ok) {
      flowErrors.push({ flowId: flow.id, errors: check.errors });
    }
    if (check.warnings.length > 0) {
      flowWarnings.push({ flowId: flow.id, warnings: check.warnings });
    }
  }

  const ok = flowErrors.length === 0;
  return {
    exitCode: ok ? 0 : 1,
    envelope: {
      ok,
      error: ok ? undefined : `Validation failed for ${flowErrors.length} flow(s).`,
      data: {
        cwd,
        lensCount: lenses.length,
        flowCount: flows.length,
        defaultCodingProvider: config.defaultCodingProvider,
        defaultDecisionProvider: config.defaultDecisionProvider,
        flowErrors,
        flowWarnings,
      },
    },
    humanText: ok
      ? `[SIMPLEFLOW][OK] Validated ${flows.length} flow(s) and ${lenses.length} lens(es) in ${cwd}.`
      : `[SIMPLEFLOW][ERROR] Flow validation failed: ${JSON.stringify(flowErrors)}`,
  };
}
