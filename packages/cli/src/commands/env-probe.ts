import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import {
  buildDefaultProviderConfigs,
  loadConfig,
  locatePresetsDir,
  resolveServerEntry as coreResolveServerEntry,
  resolveSimpleFlowHome,
  resolveSkillFile as coreResolveSkillFile,
  resolveWebDistDir as coreResolveWebDistDir,
  type SimpleFlowConfig,
} from "@simpleflow/core";

export interface CliProviderProbe {
  id: string;
  bin: string;
  resolvedPath?: string;
  available: boolean;
  status: "ok" | "not_found" | "not_executable";
}

export interface ApiProviderProbe {
  id: string;
  kind: string;
  apiKeyEnv: string;
  configured: boolean;
  model: string;
}

export interface EnvironmentProbe {
  nodeVersion: string;
  nodeSupported: boolean;
  cwd: string;
  simpleflowHome: string;
  globalConfigPath: string;
  globalConfigExists: boolean;
  projectConfigPath: string;
  projectConfigExists: boolean;
  presetsDir?: string;
  presetsAvailable: boolean;
  webDistDir?: string;
  webDistAvailable: boolean;
  serverEntry?: string;
  serverAvailable: boolean;
  skillFile?: string;
  skillAvailable: boolean;
  cliProviders: CliProviderProbe[];
  apiProviders: ApiProviderProbe[];
  activeConfig: {
    defaultCodingProvider: string;
    defaultDecisionProvider: string;
  };
  recommended: {
    codingProvider: string;
    decisionProvider: string;
    warnings: string[];
  };
}

const CLI_ENV_OVERRIDES: Record<string, string> = {
  claude: "CLAUDE_BIN",
  codex: "CODEX_BIN",
  pi: "PI_BIN",
};

export function isNodeVersionSupported(version: string, minMajor = 22, minMinor = 14): boolean {
  const clean = version.trim().replace(/^v/, "");
  const match = /^(\d+)\.(\d+)/.exec(clean);
  if (!match) return false;
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  if (major > minMajor) return true;
  if (major < minMajor) return false;
  return minor >= minMinor;
}

export function inspectExecutable(
  filePath: string
): { status: "ok" | "not_found" | "not_executable"; path?: string } {
  try {
    if (!existsSync(filePath)) return { status: "not_found" };
    if (!statSync(filePath).isFile()) return { status: "not_found" };
  } catch {
    return { status: "not_found" };
  }
  try {
    accessSync(filePath, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return { status: "ok", path: filePath };
  } catch {
    return { status: "not_executable", path: filePath };
  }
}

export function findExecutableOnPath(
  binName: string,
  env: NodeJS.ProcessEnv = process.env
): { status: "ok" | "not_found" | "not_executable"; resolvedPath?: string } {
  const trimmed = binName.trim();
  if (!trimmed) return { status: "not_found" };

  if (isAbsolute(trimmed) || trimmed.includes("/") || trimmed.includes("\\")) {
    const abs = resolve(trimmed);
    const inspected = inspectExecutable(abs);
    return { status: inspected.status, resolvedPath: inspected.path };
  }

  const pathValue = env.PATH ?? "";
  const dirs = pathValue.split(delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];

  let nonExecutablePath: string | undefined;
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${trimmed}${ext}`);
      const inspected = inspectExecutable(candidate);
      if (inspected.status === "ok") {
        return { status: "ok", resolvedPath: candidate };
      }
      if (inspected.status === "not_executable" && !nonExecutablePath) {
        nonExecutablePath = candidate;
      }
    }
  }
  if (nonExecutablePath) {
    return { status: "not_executable", resolvedPath: nonExecutablePath };
  }
  return { status: "not_found" };
}

export function resolveWebDistDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return coreResolveWebDistDir({ env });
}

export function resolveServerEntry(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const bundled = coreResolveServerEntry({ env });
  if (bundled) return bundled;
  const onPath = findExecutableOnPath("simpleflow-server", env);
  return onPath.status === "ok" ? onPath.resolvedPath : undefined;
}

export function resolveSkillFile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return coreResolveSkillFile({ env });
}

export function probeEnvironment(cwdInput: string, env: NodeJS.ProcessEnv = process.env): EnvironmentProbe {
  const cwd = resolve(cwdInput);
  const simpleflowHome = resolveSimpleFlowHome(env.SIMPLEFLOW_HOME);
  const globalConfigPath = join(simpleflowHome, "config.yaml");
  const projectConfigPath = join(cwd, ".simpleflow", "config.yaml");

  const config: SimpleFlowConfig = loadConfig(cwd, { homeDir: simpleflowHome });
  const defaults = buildDefaultProviderConfigs();
  const mergedProviders = {
    ...defaults,
    ...config.providers,
  };

  // Derive CLI provider list from registry defaults + any non-mock custom CLI providers
  const cliIds: string[] = [];
  for (const [id, cfg] of Object.entries(mergedProviders)) {
    if (cfg.tier === "cli" && cfg.kind !== "mock") {
      cliIds.push(id);
    }
  }

  const cliProviders: CliProviderProbe[] = [];
  for (const id of cliIds) {
    const cfg = mergedProviders[id]!;
    const envVar = CLI_ENV_OVERRIDES[cfg.kind];
    const bin =
      (cfg.tier === "cli" && cfg.bin ? cfg.bin : undefined) ??
      (envVar && env[envVar]?.trim() ? env[envVar]!.trim() : undefined) ??
      cfg.kind;
    const found = findExecutableOnPath(bin, env);
    cliProviders.push({
      id,
      bin,
      resolvedPath: found.resolvedPath,
      available: found.status === "ok",
      status: found.status,
    });
  }

  const apiProviders: ApiProviderProbe[] = [];
  const seenApiIds = new Set<string>();
  const preferredApiOrder = ["anthropic", "openai", "gemini", "deepseek"];
  const orderedApiIds = [
    ...preferredApiOrder.filter((id) => id in mergedProviders),
    ...Object.keys(mergedProviders).filter((id) => !preferredApiOrder.includes(id)),
  ];
  for (const id of orderedApiIds) {
    if (seenApiIds.has(id)) continue;
    const cfg = mergedProviders[id];
    if (!cfg || cfg.tier !== "api") continue;
    seenApiIds.add(id);
    const apiKeyEnv = cfg.apiKeyEnv ?? `${id.toUpperCase()}_API_KEY`;
    apiProviders.push({
      id,
      kind: cfg.kind,
      apiKeyEnv,
      configured: Boolean(env[apiKeyEnv]?.trim()),
      model: cfg.model,
    });
  }

  const presetsDir = locatePresetsDir({ env });
  const presetsAvailable = Boolean(presetsDir);
  const webDistDir = resolveWebDistDir(env);
  const serverEntry = resolveServerEntry(env);
  const skillFile = resolveSkillFile(env);

  const availableCli = cliProviders.filter((p) => p.available).map((p) => p.id);
  const availableApi = apiProviders.filter((p) => p.configured).map((p) => p.id);
  const warnings: string[] = [];

  const preferredCodingOrder = ["claude", "codex", "pi"];
  const recommendedCoding =
    preferredCodingOrder.find((id) => availableCli.includes(id)) ?? availableCli[0] ?? "mock";

  // Only Tier 2 APIs and claude support access=none (the default for synthesize nodes).
  // Both codex and pi reject access=none, so never auto-recommend them as decisionProvider.
  let recommendedDecision = "mock";
  if (availableApi[0]) {
    recommendedDecision = availableApi[0];
  } else if (availableCli.includes("claude")) {
    recommendedDecision = "claude";
  } else if (availableCli.length > 0) {
    warnings.push(
      `Detected CLI provider(s) [${availableCli.join(", ")}] without a Tier 2 API key or 'claude'. Because 'codex' and 'pi' reject access=none on synthesize nodes, defaultDecisionProvider remains 'mock' until you export an API key (e.g. ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY / DEEPSEEK_API_KEY) or override access=readonly on synthesize nodes.`
    );
  }

  return {
    nodeVersion: process.version,
    nodeSupported: isNodeVersionSupported(process.version),
    cwd,
    simpleflowHome,
    globalConfigPath,
    globalConfigExists: existsSync(globalConfigPath),
    projectConfigPath,
    projectConfigExists: existsSync(projectConfigPath),
    presetsDir,
    presetsAvailable,
    webDistDir,
    webDistAvailable: Boolean(webDistDir),
    serverEntry,
    serverAvailable: Boolean(serverEntry),
    skillFile,
    skillAvailable: Boolean(skillFile),
    cliProviders,
    apiProviders,
    activeConfig: {
      defaultCodingProvider: config.defaultCodingProvider,
      defaultDecisionProvider: config.defaultDecisionProvider,
    },
    recommended: {
      codingProvider: recommendedCoding,
      decisionProvider: recommendedDecision,
      warnings,
    },
  };
}
