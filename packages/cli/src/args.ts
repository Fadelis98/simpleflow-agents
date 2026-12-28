export interface ParsedArgs {
  command?: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
  multiFlags?: Record<string, string[]>;
}

export interface CommandArgSpec {
  name: string;
  usage: string;
  summary: string;
  boolFlags: ReadonlySet<string>;
  valueFlags: ReadonlySet<string>;
  maxPositionals: number;
}

const GLOBAL_BOOL_FLAGS: ReadonlySet<string> = new Set(["help", "json"]);

function makeSpec(
  name: string,
  usage: string,
  summary: string,
  opts: { boolFlags?: string[]; valueFlags?: string[]; maxPositionals?: number }
): CommandArgSpec {
  return {
    name,
    usage,
    summary,
    boolFlags: new Set(["help", "json", ...(opts.boolFlags ?? [])]),
    valueFlags: new Set(opts.valueFlags ?? []),
    maxPositionals: opts.maxPositionals ?? 0,
  };
}

const UI_SPEC = makeSpec(
  "ui",
  "simpleflow ui [--cwd <dir>] [--host <addr>] [--port <num>] [--allow-non-loopback] [--open] [--dry-run] [--json]",
  "Start the local multi-project Control Server and visual Web Studio",
  {
    boolFlags: ["allow-non-loopback", "open", "dry-run"],
    valueFlags: ["cwd", "host", "port"],
    maxPositionals: 0,
  }
);

export const COMMAND_SPECS: Readonly<Record<string, CommandArgSpec>> = {
  doctor: makeSpec(
    "doctor",
    "simpleflow doctor [--cwd <dir>] [--json]",
    "Check Node, coding agent CLIs (claude/codex/pi/agy/dsh/qwen), presets, and Studio readiness",
    { valueFlags: ["cwd"], maxPositionals: 0 }
  ),
  init: makeSpec(
    "init",
    "simpleflow init [--global | --project] [--cwd <dir>] [--provider <id>] [--decision-provider <id>] [--force] [--dry-run] [--json]",
    "Generate global (~/.simpleflow/config.yaml) or project (.simpleflow/) config",
    {
      boolFlags: ["global", "project", "force", "dry-run"],
      valueFlags: ["cwd", "provider", "decision-provider"],
      maxPositionals: 0,
    }
  ),
  ui: UI_SPEC,
  serve: {
    ...UI_SPEC,
    name: "serve",
    usage: UI_SPEC.usage.replace("simpleflow ui", "simpleflow serve"),
  },
  skill: makeSpec(
    "skill",
    "simpleflow skill [path|print|install] [--mode on-demand|proactive] [--target claude|codex|antigravity|agy|agents|custom] [--global|--project|--scope global|project] [--dir <path>] [--cwd <dir>] [--force] [--dry-run] [--json]",
    "Locate, print, or install the orchestrator skill + preset examples",
    {
      boolFlags: ["global", "project", "force", "dry-run"],
      valueFlags: ["mode", "cwd", "target", "scope", "dir"],
      maxPositionals: 1,
    }
  ),
  validate: makeSpec(
    "validate",
    "simpleflow validate [--cwd <dir>] [--json]",
    "Validate preset & workspace .sf flows, lenses, and config",
    { valueFlags: ["cwd"], maxPositionals: 0 }
  ),
  lint: makeSpec(
    "lint",
    "simpleflow lint [path... | --all] [--cwd <dir>] [--json]",
    "Static lint for flows, packs, lenses, access conflicts, loops, and prompt budgets",
    { boolFlags: ["all"], valueFlags: ["cwd"], maxPositionals: Number.POSITIVE_INFINITY }
  ),
  list: makeSpec(
    "list",
    "simpleflow list [flows|lenses|runs|all] [--pack <name>] [--cwd <dir>] [--json]",
    "List available flows, lenses (with --pack <name>), or persisted runs",
    { valueFlags: ["cwd", "pack"], maxPositionals: 1 }
  ),
  run: makeSpec(
    "run",
    "simpleflow run (--flow <name|path> | --script <sf> | --script-stdin) [--cwd <dir>] [--input-file <path> | --input-json <json>] [--lenses <id1,id2>] [--inject <text>] [--inject-file <path>]... [--provider <id>] [--decision-provider <id>] [--progress text|jsonl|quiet] [--quiet] [--dry-run] [--json]",
    "Execute a .sf flow (or inline/stdin script)",
    {
      boolFlags: ["script-stdin", "dry-run", "quiet"],
      valueFlags: [
        "cwd",
        "flow",
        "script",
        "input-file",
        "input-json",
        "lenses",
        "inject",
        "inject-file",
        "provider",
        "decision-provider",
        "progress",
      ],
      maxPositionals: 0,
    }
  ),
  call: makeSpec(
    "call",
    "simpleflow call <agent|synthesize> [--prompt <text>] [--cwd <dir>] [--id <node_id>] [--provider <id>] [--model <id>] [--mode fresh|resume|fork] [--session-id <id>] [--access none|readonly|write | --readonly] [--lenses <id1,id2>] [--inject <text>] [--inject-file <path>]... [--output-schema SynthesizeResult|JsonObject] [--from-file <p1,p2>] [--json]",
    "Invoke a single atomic primitive directly from scripts",
    {
      boolFlags: ["readonly"],
      valueFlags: [
        "cwd",
        "id",
        "provider",
        "model",
        "prompt",
        "inject",
        "inject-file",
        "session-id",
        "access",
        "mode",
        "lenses",
        "output-schema",
        "from-file",
      ],
      maxPositionals: 1,
    }
  ),
  resume: makeSpec(
    "resume",
    "simpleflow resume <run_id> (--decision-file <path> | --decision-json <json> | --decision-stdin) [--cwd <dir>] [--progress text|jsonl|quiet] [--quiet] [--dry-run] [--json]",
    "Resume a WAITING_HUMAN run with a GateDecision",
    {
      boolFlags: ["decision-stdin", "dry-run", "quiet"],
      valueFlags: ["cwd", "decision-file", "decision-json", "progress"],
      maxPositionals: 1,
    }
  ),
  retry: makeSpec(
    "retry",
    "simpleflow retry <run_id> [--mode resume|fresh] [--step <id1,id2>] [--timeout <ms>] [--idle-timeout <ms>] [--cwd <dir>] [--progress text|jsonl|quiet] [--quiet] [--dry-run] [--json]",
    "Retry failed frontier step(s) of a run",
    {
      boolFlags: ["dry-run", "quiet"],
      valueFlags: ["cwd", "mode", "timeout", "idle-timeout", "step", "progress"],
      maxPositionals: 1,
    }
  ),
  status: makeSpec(
    "status",
    "simpleflow status [run_id] [--cwd <dir>] [--recent <1..20>] [--json]",
    "Compact live run status snapshot (omits run_id -> latest/active)",
    { valueFlags: ["cwd", "recent"], maxPositionals: 1 }
  ),
  inspect: makeSpec(
    "inspect",
    "simpleflow inspect (<run_id> | --latest) [--cwd <dir>] [--summary | --step <id> [--stream-tail <N>]] [--compact-gate] [--events] [--json]",
    "Inspect persisted run state, step artifacts, stream tail, or events",
    {
      boolFlags: ["latest", "events", "summary", "compact-gate"],
      valueFlags: ["cwd", "step", "stream-tail", "run"],
      maxPositionals: 1,
    }
  ),
  export: makeSpec(
    "export",
    "simpleflow export (--flow <name|path> | <name|path> | --lens <id>) [--bundle-lenses] [--out <path>] [--cwd <dir>] [--json]",
    "Export a flow script (--bundle-lenses) or lens definition (--lens <id>)",
    {
      boolFlags: ["bundle-lenses"],
      valueFlags: ["cwd", "lens", "out", "flow"],
      maxPositionals: 1,
    }
  ),
  format: makeSpec(
    "format",
    "simpleflow format <path.sf> [--group | --ungroup] [--write] [--cwd <dir>] [--json]",
    "Canonicalize a .sf flow script (--write to update file)",
    {
      boolFlags: ["write", "group", "ungroup"],
      valueFlags: ["cwd", "flow"],
      maxPositionals: 1,
    }
  ),
  "verify-golden": makeSpec(
    "verify-golden",
    "simpleflow verify-golden [--dir <scenarios_dir>] [--json]",
    "Run deterministic Mock-driver golden scenarios",
    { valueFlags: ["dir"], maxPositionals: 0 }
  ),
};

function helpHint(command?: string): string {
  return command ? `Run 'simpleflow ${command} --help' for usage.` : "Run 'simpleflow --help' for usage.";
}

function unknownOptionError(option: string, command?: string): Error {
  const scope = command ? ` for command '${command}'` : "";
  return new Error(`Unknown option '${option}'${scope}. ${helpHint(command)}`);
}

function parseBoolInlineValue(key: string, val: string): boolean {
  if (val === "true") return true;
  if (val === "false") return false;
  throw new Error(`Invalid boolean value '${val}' for option '--${key}'. Expected 'true' or 'false'.`);
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  let command: string | undefined;
  let spec: CommandArgSpec | undefined;
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const multiFlags: Record<string, string[]> = {};
  let endOfOptions = false;

  let i = 0;
  while (i < argv.length) {
    const token = argv[i]!;

    if (!command) {
      if (token === "-h" || token === "--help") {
        flags.help = true;
        i += 1;
        continue;
      }
      if (token === "--") {
        endOfOptions = true;
        i += 1;
        continue;
      }
      if (!endOfOptions && token.startsWith("--")) {
        const eqIdx = token.indexOf("=");
        const key = eqIdx > 2 ? token.slice(2, eqIdx) : token.slice(2);
        const inlineVal = eqIdx > 2 ? token.slice(eqIdx + 1) : undefined;
        if (!key || !GLOBAL_BOOL_FLAGS.has(key)) {
          throw unknownOptionError(key ? `--${key}` : token);
        }
        flags[key] = inlineVal !== undefined ? parseBoolInlineValue(key, inlineVal) : true;
        i += 1;
        continue;
      }
      if (!endOfOptions && token.startsWith("-") && token.length > 1) {
        throw unknownOptionError(token);
      }
      command = token;
      spec = COMMAND_SPECS[command];
      if (!spec) {
        throw new Error(`Unknown command '${command}'. Run 'simpleflow --help' for available commands.`);
      }
      i += 1;
      continue;
    }

    if (endOfOptions) {
      positionals.push(token);
      i += 1;
      continue;
    }
    if (token === "--") {
      endOfOptions = true;
      i += 1;
      continue;
    }
    if (token === "-h") {
      flags.help = true;
      i += 1;
      continue;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx === 2 || token === "--") {
        throw unknownOptionError(token, command);
      }
      const key = eqIdx > 2 ? token.slice(2, eqIdx) : token.slice(2);
      const inlineVal = eqIdx > 2 ? token.slice(eqIdx + 1) : undefined;
      if (spec!.boolFlags.has(key)) {
        flags[key] = inlineVal !== undefined ? parseBoolInlineValue(key, inlineVal) : true;
        i += 1;
        continue;
      }
      if (spec!.valueFlags.has(key)) {
        if (inlineVal !== undefined) {
          flags[key] = inlineVal;
          multiFlags[key] = [...(multiFlags[key] ?? []), inlineVal];
          i += 1;
          continue;
        }
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Option '--${key}' requires a value. ${helpHint(command)}`);
        }
        flags[key] = next;
        multiFlags[key] = [...(multiFlags[key] ?? []), next];
        i += 2;
        continue;
      }
      throw unknownOptionError(`--${key}`, command);
    }
    if (token.startsWith("-") && token.length > 1) {
      throw unknownOptionError(token, command);
    }

    positionals.push(token);
    i += 1;
  }

  if (command && spec && !getBoolFlag(flags, "help") && positionals.length > spec.maxPositionals) {
    const extra = positionals.slice(spec.maxPositionals).join(" ");
    throw new Error(`Unexpected positional argument(s) for command '${command}': ${extra}. ${helpHint(command)}`);
  }

  return {
    command,
    positionals,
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

export function renderCommandHelpText(command: string): string {
  const spec = COMMAND_SPECS[command];
  if (!spec) return renderHelpText();
  const valueList = [...spec.valueFlags].map((f) => `--${f} <value>`);
  const boolList = [...spec.boolFlags].map((f) => (f === "help" ? "--help, -h" : `--${f}`));
  const allOptions = [...valueList, ...boolList];
  return [
    `SimpleFlow CLI — ${spec.name}`,
    "",
    spec.summary,
    "",
    "Usage:",
    `  ${spec.usage}`,
    "",
    "Accepted Options:",
    ...allOptions.map((opt) => `  ${opt}`),
    "",
    "Run 'simpleflow --help' for all commands and detailed descriptions.",
    "",
  ].join("\n");
}

export function renderHelpText(): string {
  return `SimpleFlow CLI — Programmable Graph Flow Engine & Lens System

Usage:
  simpleflow <command> [options]

Commands:
  doctor                           Check Node, coding agent CLIs (claude/codex/pi/agy/dsh/qwen), presets, and Studio readiness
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
  --target <claude|codex|antigravity|agy|agents|custom>  Target agent for 'skill install' (use --dir <path> with custom)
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
  --provider <id>                  Override default coding provider (e.g. mock, claude, codex, pi, antigravity, dsh, qwen)
  --decision-provider <id>         Override default decision/synthesis CLI provider (e.g. mock, claude, codex, pi, antigravity, dsh, qwen)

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
