import type { Flow } from "../contracts/index.js";
import { parseFlowScript } from "./parser.js";
import { FlowScriptSyntaxError } from "./tokenizer.js";

const LEGACY_PROBE_PATTERN = /Invalid node kind 'probe'|Unknown node attribute 'allow_noop'/;

export class LegacyFlowSnapshotError extends Error {
  readonly code = "LEGACY_PROBE_SNAPSHOT" as const;

  constructor(
    readonly runId: string,
    readonly causeMessage: string
  ) {
    super(
      `Run '${runId}' uses a persisted flow snapshot containing removed 'probe' / 'allow_noop' syntax (ADR 0009: ${causeMessage}). Persisted pre-ADR-0009 snapshots are not automatically migrated—start a fresh run with the updated flow (replace 'probe' with 'agent readonly mode=resume from=[<target>]').`
    );
    this.name = "LegacyFlowSnapshotError";
  }
}

export function isLegacyProbeErrorMessage(message: string): boolean {
  return LEGACY_PROBE_PATTERN.test(message);
}

export function parseRunFlowSnapshot(runId: string, script: string): Flow {
  try {
    return parseFlowScript(script);
  } catch (err) {
    if (err instanceof FlowScriptSyntaxError && isLegacyProbeErrorMessage(err.message)) {
      throw new LegacyFlowSnapshotError(runId, err.message);
    }
    throw err;
  }
}
