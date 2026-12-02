import { resolve } from "node:path";
import type { CliEnvelope } from "@simpleflow/core";
import { getStringFlag, type ParsedArgs } from "../args.js";
import { probeEnvironment, type CliProviderProbe } from "./env-probe.js";

function formatCliProbe(p: CliProviderProbe): string {
  if (p.status === "ok") {
    return `  - ${p.id.padEnd(8)} OK (${p.resolvedPath})`;
  }
  if (p.status === "not_executable") {
    return `  - ${p.id.padEnd(8)} FOUND BUT NOT EXECUTABLE (${p.resolvedPath}; check chmod +x)`;
  }
  return `  - ${p.id.padEnd(8)} not found (bin=${p.bin})`;
}

export function handleDoctor(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const report = probeEnvironment(cwd);

  const nextSteps: string[] = [];
  const hasRealCli = report.cliProviders.some((p) => p.available);
  const hasRealApi = report.apiProviders.some((p) => p.configured);

  if (!report.nodeSupported) {
    nextSteps.push("Upgrade Node.js to >= 22.14.0.");
  }
  if (!report.presetsAvailable) {
    nextSteps.push(
      "Preset flows/lenses were not found; set SIMPLEFLOW_PRESETS_DIR or SIMPLEFLOW_ROOT, or reinstall SimpleFlow."
    );
  }
  if (!report.webDistAvailable) {
    nextSteps.push("Web Studio bundle is not built yet; run `pnpm run build` to serve Studio via `simpleflow ui`.");
  }
  if (
    report.activeConfig.defaultCodingProvider === "mock" &&
    (hasRealCli || hasRealApi)
  ) {
    nextSteps.push(
      `Run \`simpleflow init --global\` to configure default providers (recommended: coding=${report.recommended.codingProvider}, decision=${report.recommended.decisionProvider}).`
    );
  }
  if (!hasRealCli && !hasRealApi) {
    nextSteps.push(
      "No real coding agent CLIs (claude/codex/pi) or API keys detected. You can still try mock mode: `simpleflow run --flow diff-review-gate --input-json '{\"task\":\"Demo\"}'`, or install claude/codex and re-run `simpleflow doctor`."
    );
  }
  if (report.skillAvailable) {
    nextSteps.push(
      "Optional: install the frontend agent skill with `simpleflow skill install --target claude` (or `--target codex`)."
    );
  }

  const ok = report.nodeSupported && report.presetsAvailable;
  const lines: string[] = [
    "SimpleFlow Doctor",
    `  Node.js:          ${report.nodeVersion} (${report.nodeSupported ? "OK" : "REQUIRES >= 22.14.0"})`,
    `  Workspace (--cwd): ${report.cwd}`,
    `  SIMPLEFLOW_HOME:  ${report.simpleflowHome}`,
    `  Global config:    ${report.globalConfigPath} (${report.globalConfigExists ? "present" : "not created"})`,
    `  Project config:   ${report.projectConfigPath} (${report.projectConfigExists ? "present" : "not created"})`,
    `  Presets:          ${report.presetsDir ?? "not found"} (${report.presetsAvailable ? "OK" : "MISSING"})`,
    `  Server entry:     ${report.serverEntry ?? "not found"} (${report.serverAvailable ? "OK" : "MISSING"})`,
    `  Web Studio dist:  ${report.webDistDir ?? "not built"} (${report.webDistAvailable ? "OK" : "NOT BUILT"})`,
    `  Agent Skill:      ${report.skillFile ?? "not found"} (${report.skillAvailable ? "OK" : "MISSING"})`,
    "",
    "Active Default Providers:",
    `  defaultCodingProvider:   ${report.activeConfig.defaultCodingProvider}`,
    `  defaultDecisionProvider: ${report.activeConfig.defaultDecisionProvider}`,
    "",
    "Tier 1 Coding Agent CLIs:",
    ...report.cliProviders.map(formatCliProbe),
    "",
    "Tier 2 Decision API Keys (presence only):",
    ...report.apiProviders.map(
      (p) => `  - ${p.id.padEnd(10)} ${p.configured ? "SET" : "unset"} (${p.apiKeyEnv}, model=${p.model})`
    ),
  ];

  if (report.recommended.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const w of report.recommended.warnings) {
      lines.push(`  ! ${w}`);
    }
  }
  if (nextSteps.length > 0) {
    lines.push("", "Next Steps:");
    for (const step of nextSteps) {
      lines.push(`  - ${step}`);
    }
  }

  return {
    exitCode: ok ? 0 : 1,
    envelope: {
      ok,
      error: ok ? undefined : "SimpleFlow environment check found required issues.",
      data: {
        ...report,
        nextSteps,
      },
    },
    humanText: lines.join("\n"),
  };
}
