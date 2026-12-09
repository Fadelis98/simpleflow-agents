export interface ParsedArgs {
  command?: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
  multiFlags?: Record<string, string[]>;
}

const BOOLEAN_FLAGS = new Set([
  "json",
  "dry-run",
  "help",
  "h",
  "events",
  "script-stdin",
  "decision-stdin",
  "summary",
  "readonly",
  "bundle-lenses",
  "write",
  "group",
  "ungroup",
  "all",
  "quiet",
  "compact-gate",
  "latest",
  "global",
  "project",
  "force",
  "open",
  "allow-non-loopback",
]);

export function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const multiFlags: Record<string, string[]> = {};

  let i = 0;
  while (i < argv.length) {
    const token = argv[i]!;
    if (token === "-h") {
      flags.help = true;
      i += 1;
      continue;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags[key] = val;
        multiFlags[key] = [...(multiFlags[key] ?? []), val];
        i += 1;
        continue;
      }
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        i += 1;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Flag '--${key}' requires a value. Run 'simpleflow --help' for usage.`);
      }
      flags[key] = next;
      multiFlags[key] = [...(multiFlags[key] ?? []), next];
      i += 2;
      continue;
    }
    positionals.push(token);
    i += 1;
  }

  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    flags,
    multiFlags,
  };
}

export function getStringArrayFlag(parsed: ParsedArgs, key: string): string[] {
  const multi = parsed.multiFlags?.[key];
  if (multi && multi.length > 0) return multi;
  const single = parsed.flags[key];
  return typeof single === "string" ? [single] : [];
}

export function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

export function getBoolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === "true";
}

export function renderHelpText(): string {
  return `SimpleFlow CLI — Programmable Graph Flow Engine & Lens System

Usage:
  simpleflow <command> [options]

Commands:
  doctor                           Check Node, coding agent CLIs (claude/codex/pi/agy), presets, and Studio readiness
  init                             Generate global (~/.simpleflow/config.yaml) or project (.simpleflow/) config
  ui (alias: serve)                Start the local multi-project Control Server and visual Web Studio
  skill [path|print|install]       Locate, print, or install the orchestrator skill (--mode on-demand|proactive) + preset examples
  validate                         Validate preset & workspace .sf flows, lenses, and config
  lint [path... | --all]           Static lint for flows, packs, lenses, access conflicts, loops, and prompt budgets
  list [flows|lenses|runs]         List available flows, lenses (with --pack <name>), or persisted runs
  run --flow <name|path>           Execute a .sf flow (or --script / --script-stdin)
  call <agent|synthesize>          Invoke a single atomic primitive directly from scripts
  resume <run_id>                  Resume a WAITING_HUMAN run (--decision-file / --decision-json / --decision-stdin)
  retry <run_id>                   Retry failed frontier step(s) (--mode resume|fresh, --step, --timeout, --idle-timeout)
  status [run_id]                  Compact live run status snapshot (elapsed, idle, recent normalized actions; omits run_id -> latest/active)
  inspect <run_id>                 Inspect persisted run state (--summary, --step <id>, --stream-tail <N>, --compact-gate, --events)
  export --flow <name|path>        Export a flow script (--bundle-lenses) or lens definition (--lens <id>)
  format <path.sf>                 Canonicalize a .sf flow script (--write to update file)
  verify-golden                    Run deterministic Mock-driver golden scenarios

Onboarding & Studio Options:
  --global / --project             Target ~/.simpleflow (default for init) or <cwd>/.simpleflow
  --force                          Overwrite existing config/skill during init or skill install
  --host <addr> / --port <num>     Bind address/port for 'ui' (default: 127.0.0.1:4310)
  --allow-non-loopback             Explicitly allow binding 'ui' to a non-loopback host (UNAUTHENTICATED — use with caution)
  --open                           Open the Studio URL in the default browser on 'ui' startup
  --target <claude|codex|agents|custom>  Target agent for 'skill install' (use --dir <path> with custom)
  --mode <on-demand|proactive>           Skill activation mode for 'skill install/print' (default: on-demand)

Common Options:
  --cwd <dir>                      Target workspace directory (defaults to current dir)
  --dry-run                        Validate and print plan without mutating or invoking agents
  --progress <text|jsonl|quiet>    Live stderr progress format (default: text; jsonl emits structured anchor/actions/heartbeats)
  --quiet                          Suppress live stderr progress output (alias for --progress quiet)
  --json                           Emit machine-readable JSON envelope
  --help, -h                       Show this help message

Run Options:
  --flow <name|path>               Preset/user flow ID or .sf file path
  --script <sf-text>               Inline .sf script text to execute
  --script-stdin                   Read .sf script text from stdin
  --input-file <path>              JSON file passed as flow input
  --input-json <json>              Inline JSON object passed as flow input
  --lenses <id1,id2>               Extra Lens IDs injected across the run
  --inject <text>                  Ad-hoc instruction appended to handoffs
  --inject-file <path>             Read UTF-8 file and append to --inject (repeatable; works on run & call)
  --pack <name>                    Filter 'list flows|lenses' by pack directory name
  --provider <id>                  Override default coding provider (e.g. mock, claude, codex, pi, antigravity)
  --decision-provider <id>         Override default decision/synthesis CLI provider (e.g. mock, claude, codex, pi, antigravity)

Call Options (simpleflow call <agent|synthesize>):
  --prompt <text>                  Prompt text (required for agent)
  --id <node_id>                   Custom step identifier
  --mode <fresh|resume|fork>       Session lifecycle mode
  --session-id <id>                Existing session ID for resume/fork
  --access <none|readonly|write>   Node tool/sandbox access level
  --readonly                       Enforce workspace readonly guard (alias for --access readonly)
  --output-schema <name>           SynthesizeResult or JsonObject
  --from-file <path1,path2>        Upstream text/JSON file(s) for synthesize

Resume & Inspect Options:
  --decision-file <path>           GateDecision JSON file for 'resume'
  --decision-json <json>           Inline GateDecision JSON object for 'resume'
  --decision-stdin                 Read GateDecision JSON object from stdin for 'resume'
  --summary                        Return compact step previews + artifact paths for 'inspect'
  --step <step_id>                 Return full record + artifact path for one step in 'inspect'
  --events                         Include append-only event stream in 'inspect'

Exit Codes:
  0   COMPLETED / validation passed
  20  WAITING_HUMAN (paused at gate; submit GateDecision via 'simpleflow resume')
  1   FAILED / ABORTED / CLI error
`;
}
