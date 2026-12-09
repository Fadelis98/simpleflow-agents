import { resolve } from "node:path";
import { locateRun, RunStore } from "@simpleflow/core";
import { getStringFlag, type ParsedArgs } from "../args.js";

export function resolveRunStoreForCommand(
  parsed: ParsedArgs,
  runId?: string
): { cwd: string; store: RunStore } {
  const explicitCwd = getStringFlag(parsed.flags, "cwd");
  if (explicitCwd) {
    const cwd = resolve(explicitCwd);
    return { cwd, store: new RunStore(cwd) };
  }
  const cwd = resolve(process.cwd());
  if (runId) {
    try {
      const located = locateRun(runId, { cwd });
      return { cwd: located.cwd, store: new RunStore(located.cwd, located.runsDir) };
    } catch {
      // Fall back to local cwd RunStore so caller emits standard not-found error
    }
  }
  return { cwd, store: new RunStore(cwd) };
}
