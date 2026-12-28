import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildDefaultProviderConfigs,
  loadConfig,
  loadScopedRawConfig,
  saveConfig,
  SimpleFlowConfigSchema,
  type AssetScope,
  type CliEnvelope,
  type ProviderConfig,
  type SimpleFlowConfig,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { probeEnvironment } from "./env-probe.js";

function checkGitignoreHints(cwd: string): string[] {
  const gitignorePath = join(cwd, ".gitignore");
  if (!existsSync(gitignorePath)) {
    return ["Consider adding `.simpleflow/runs/` and `.simpleflow/config.yaml` to `.gitignore`."];
  }
  const activeLines = readFileSync(gitignorePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  const hasPattern = (needle: string): boolean =>
    activeLines.some((line) => line === needle || line === `**/${needle}` || line === ".simpleflow/" || line === ".simpleflow");

  const missing: string[] = [];
  if (!hasPattern(".simpleflow/runs/") && !hasPattern(".simpleflow/runs")) {
    missing.push(".simpleflow/runs/");
  }
  if (!hasPattern(".simpleflow/config.yaml")) {
    missing.push(".simpleflow/config.yaml");
  }
  if (missing.length === 0) return [];
  return [`Consider adding ${missing.map((m) => `\`${m}\``).join(" and ")} to .gitignore.`];
}

export function handleInit(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const useProject = getBoolFlag(parsed.flags, "project");
  const useGlobal = getBoolFlag(parsed.flags, "global");
  if (useProject && useGlobal) {
    throw new Error("Specify either --global or --project, not both.");
  }

  const scope: AssetScope = useProject ? "project" : "global";
  const force = getBoolFlag(parsed.flags, "force");
  const dryRun = getBoolFlag(parsed.flags, "dry-run");

  const probe = probeEnvironment(cwd);
  const loadedMerged = loadConfig(cwd, { homeDir: probe.simpleflowHome });
  const existingScopedRaw = loadScopedRawConfig(cwd, { scope, homeDir: probe.simpleflowHome });
  const existingScopedParsed = SimpleFlowConfigSchema.parse(existingScopedRaw);

  const explicitProvider = getStringFlag(parsed.flags, "provider");
  const codingProvider = explicitProvider ?? probe.recommended.codingProvider;
  const decisionProvider =
    getStringFlag(parsed.flags, "decision-provider") ??
    (explicitProvider ? codingProvider : probe.recommended.decisionProvider);

  const knownProviders = new Set<string>([
    ...Object.keys(buildDefaultProviderConfigs()),
    ...Object.keys(loadedMerged.providers),
    ...Object.keys(existingScopedParsed.providers),
  ]);
  if (!knownProviders.has(codingProvider)) {
    throw new Error(
      `Unknown coding provider '${codingProvider}'. Known providers: ${[...knownProviders].sort().join(", ")}.`
    );
  }
  if (!knownProviders.has(decisionProvider)) {
    throw new Error(
      `Unknown decision provider '${decisionProvider}'. Known providers: ${[...knownProviders].sort().join(", ")}.`
    );
  }

  const targetDir = scope === "global" ? probe.simpleflowHome : join(cwd, ".simpleflow");
  const targetConfigPath = join(targetDir, "config.yaml");
  const alreadyExists = existsSync(targetConfigPath);

  if (alreadyExists && !force && !dryRun) {
    throw new Error(
      `Config already exists at ${targetConfigPath}. Re-run with --force to update default providers (existing custom providers are preserved).`
    );
  }

  // Preserve any existing custom providers when updating with --force so init never silently drops user overrides.
  const preservedProviders: Record<string, ProviderConfig> =
    alreadyExists ? { ...existingScopedParsed.providers } : {};

  const config: SimpleFlowConfig = {
    defaultCodingProvider: codingProvider,
    defaultDecisionProvider: decisionProvider,
    providers: preservedProviders,
  };

  const createdDirs: string[] = [];
  if (!dryRun) {
    for (const sub of ["flows", "lenses"]) {
      const dir = join(targetDir, sub);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
        createdDirs.push(dir);
      }
    }
    saveConfig(cwd, config, { scope, homeDir: probe.simpleflowHome });
  }

  const warnings = [...probe.recommended.warnings];
  const hints: string[] = [];
  if (scope === "project") {
    hints.push(...checkGitignoreHints(cwd));
  }
  if (codingProvider === "mock") {
    hints.push(
      "Initialized with 'mock' provider. Install claude/codex/pi/agy/dsh/qwen or pass --provider <id> once available."
    );
  } else {
    hints.push(
      `Try a safe read-only review on any repo: simpleflow run --flow diff-review-gate --input-json '{"task":"Review current changes"}'`
    );
  }
  hints.push("Start the visual Studio UI anytime with: simpleflow ui");

  const preservedIds = Object.keys(preservedProviders);
  const lines = [
    dryRun
      ? `[SIMPLEFLOW][DRY-RUN] Would initialize ${scope} config at ${targetConfigPath}`
      : `[SIMPLEFLOW][OK] Initialized ${scope} config at ${targetConfigPath}`,
    `  defaultCodingProvider:   ${config.defaultCodingProvider}`,
    `  defaultDecisionProvider: ${config.defaultDecisionProvider}`,
    ...(preservedIds.length > 0
      ? [`  preservedProviders:      ${preservedIds.join(", ")}`]
      : []),
    ...(alreadyExists && dryRun && !force
      ? ["  Note: target config already exists (pass --force to update defaults while preserving custom providers)."]
      : []),
    ...(warnings.length > 0 ? ["", "Warnings:", ...warnings.map((w) => `  ! ${w}`)] : []),
    ...(hints.length > 0 ? ["", "Next Steps:", ...hints.map((h) => `  - ${h}`)] : []),
  ];

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      data: {
        dryRun,
        scope,
        configPath: targetConfigPath,
        alreadyExists,
        overwrote: !dryRun && alreadyExists && force,
        preservedProviders: preservedIds,
        createdDirs,
        config,
        warnings,
        hints,
      },
    },
    humanText: lines.join("\n"),
  };
}
