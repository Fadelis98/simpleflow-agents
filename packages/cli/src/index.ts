#!/usr/bin/env node
import type { CliEnvelope } from "@simpleflow/core";
import { getBoolFlag, parseCliArgs, renderCommandHelpText, renderHelpText } from "./args.js";
import { handleCall } from "./commands/call.js";
import { handleDoctor } from "./commands/doctor.js";
import { handleExport } from "./commands/export.js";
import { handleFormat } from "./commands/format.js";
import { handleInit } from "./commands/init.js";
import { handleInspect } from "./commands/inspect.js";
import { handleLint } from "./commands/lint.js";
import { handleList } from "./commands/list.js";
import { handleResume } from "./commands/resume.js";
import { handleRetry } from "./commands/retry.js";
import { handleRun } from "./commands/run.js";
import { handleSkill } from "./commands/skill.js";
import { handleStatus } from "./commands/status.js";
import { handleUi } from "./commands/ui.js";
import { handleValidate } from "./commands/validate.js";
import { handleVerifyGolden } from "./commands/verify-golden.js";

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  const jsonMode = getBoolFlag(parsed.flags, "json");

  if (getBoolFlag(parsed.flags, "help") || !parsed.command) {
    const helpText = parsed.command ? renderCommandHelpText(parsed.command) : renderHelpText();
    if (jsonMode) {
      const envelope: CliEnvelope = {
        ok: true,
        data: parsed.command ? { command: parsed.command, help: helpText } : { help: helpText },
      };
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      console.log(helpText);
    }
    process.exit(0);
  }

  let outcome: { exitCode: number; envelope: CliEnvelope; humanText: string };
  switch (parsed.command) {
    case "doctor":
      outcome = handleDoctor(parsed);
      break;
    case "init":
      outcome = handleInit(parsed);
      break;
    case "ui":
    case "serve":
      outcome = await handleUi(parsed);
      break;
    case "skill":
      outcome = handleSkill(parsed);
      break;
    case "validate":
      outcome = handleValidate(parsed);
      break;
    case "lint":
      outcome = handleLint(parsed);
      break;
    case "list":
      outcome = handleList(parsed);
      break;
    case "run":
      outcome = await handleRun(parsed);
      break;
    case "call":
      outcome = await handleCall(parsed);
      break;
    case "resume":
      outcome = await handleResume(parsed);
      break;
    case "retry":
      outcome = await handleRetry(parsed);
      break;
    case "status":
      outcome = handleStatus(parsed);
      break;
    case "inspect":
      outcome = handleInspect(parsed);
      break;
    case "export":
      outcome = handleExport(parsed);
      break;
    case "format":
      outcome = handleFormat(parsed);
      break;
    case "verify-golden":
      outcome = await handleVerifyGolden(parsed);
      break;
    default:
      throw new Error(`Unknown command '${parsed.command}'. Run 'simpleflow --help' for available commands.`);
  }

  if (jsonMode) {
    console.log(JSON.stringify(outcome.envelope, null, 2));
  } else if (outcome.humanText) {
    console.log(outcome.humanText);
  }
  process.exit(outcome.exitCode);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  const wantJson = process.argv.some((arg) => arg === "--json" || arg === "--json=true");
  if (wantJson) {
    const envelope: CliEnvelope = { ok: false, error: message };
    console.log(JSON.stringify(envelope, null, 2));
  } else {
    console.error(`[SIMPLEFLOW][ERROR] ${message}`);
  }
  process.exit(1);
});
