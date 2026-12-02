import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import {
  FlowSchema,
  LensSchema,
  SimpleFlowConfigSchema,
  type AssetScope,
  type Flow,
  type InlineLens,
  type Lens,
  type SimpleFlowConfig,
} from "../contracts/index.js";
import {
  formatFlowScript,
  parseFlowScript,
  validateFlowGraph,
  type FlowValidationResult,
} from "../dsl/index.js";
import { resolveSimpleFlowHome } from "./global-registry.js";
import { locatePresetsDir } from "./package-assets.js";

export interface AssetLoadOptions {
  cwd: string;
  presetsDir?: string;
  homeDir?: string;
}

export interface AssetScopeWriteOptions {
  scope?: AssetScope;
  homeDir?: string;
}

export function resolvePresetsDir(override?: string, env: NodeJS.ProcessEnv = process.env): string {
  const located = locatePresetsDir({ override, env });
  if (located) return located;
  if (override?.trim()) return resolve(override.trim());
  if (env.SIMPLEFLOW_PRESETS_DIR?.trim()) return resolve(env.SIMPLEFLOW_PRESETS_DIR.trim());
  throw new Error(
    "SimpleFlow presets directory (presets/flows & presets/lenses) was not found. Set SIMPLEFLOW_PRESETS_DIR or SIMPLEFLOW_ROOT, or reinstall SimpleFlow."
  );
}

function readFilesByExts(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => exts.some((ext) => f.endsWith(ext)))
    .sort()
    .map((f) => join(dir, f));
}

function parseFlowFile(file: string, source: "preset" | "global" | "project" | "file"): Flow {
  const rawText = readFileSync(file, "utf8");
  if (file.endsWith(".sf")) {
    const flow = parseFlowScript(rawText);
    return { ...flow, source, filePath: file, rawScript: rawText };
  }
  const rawObj = YAML.parse(rawText) as unknown;
  const flow = FlowSchema.parse(rawObj);
  return { ...flow, source, filePath: file, rawScript: formatFlowScript(flow) };
}

function resolveScopeBaseDir(cwd: string, opts?: AssetScopeWriteOptions): { dir: string; source: "global" | "project" } {
  const scope = opts?.scope ?? "project";
  if (scope === "global") {
    return { dir: resolveSimpleFlowHome(opts?.homeDir), source: "global" };
  }
  return { dir: join(resolve(cwd), ".simpleflow"), source: "project" };
}

export function loadLenses(opts: AssetLoadOptions): Lens[] {
  const presetsDir = resolvePresetsDir(opts.presetsDir);
  const homeDir = resolveSimpleFlowHome(opts.homeDir);
  const byId = new Map<string, Lens>();

  for (const file of readFilesByExts(join(presetsDir, "lenses"), [".yaml", ".yml"])) {
    const raw = YAML.parse(readFileSync(file, "utf8")) as unknown;
    const lens = LensSchema.parse(raw);
    byId.set(lens.id, { ...lens, source: "preset", filePath: file });
  }

  const globalLensesDir = join(homeDir, "lenses");
  const projectLensesDir = join(resolve(opts.cwd), ".simpleflow", "lenses");

  if (resolve(globalLensesDir) !== resolve(projectLensesDir)) {
    for (const file of readFilesByExts(globalLensesDir, [".yaml", ".yml"])) {
      const raw = YAML.parse(readFileSync(file, "utf8")) as unknown;
      const lens = LensSchema.parse(raw);
      byId.set(lens.id, { ...lens, source: "global", filePath: file });
    }
  }

  for (const file of readFilesByExts(projectLensesDir, [".yaml", ".yml"])) {
    const raw = YAML.parse(readFileSync(file, "utf8")) as unknown;
    const lens = LensSchema.parse(raw);
    byId.set(lens.id, { ...lens, source: "project", filePath: file });
  }

  return [...byId.values()];
}

export function saveUserLens(
  cwd: string,
  lensInput: Omit<Lens, "source" | "filePath">,
  opts?: AssetScopeWriteOptions
): Lens {
  const lens = LensSchema.parse(lensInput);
  const { dir: baseDir, source } = resolveScopeBaseDir(cwd, opts);
  const dir = join(baseDir, "lenses");
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, `${lens.id}.yaml`);
  const doc = {
    id: lens.id,
    name: lens.name,
    tags: lens.tags,
    description: lens.description,
    prompt: lens.prompt,
  };
  writeFileSync(filePath, YAML.stringify(doc), "utf8");
  return { ...lens, source, filePath };
}

export function deleteUserLens(cwd: string, lensId: string, opts?: AssetScopeWriteOptions): boolean {
  const safe = lensId.replace(/[^a-z0-9-_]/gi, "");
  const { dir: baseDir } = resolveScopeBaseDir(cwd, opts);
  const yamlPath = join(baseDir, "lenses", `${safe}.yaml`);
  const ymlPath = join(baseDir, "lenses", `${safe}.yml`);
  if (existsSync(yamlPath)) {
    rmSync(yamlPath);
    return true;
  }
  if (existsSync(ymlPath)) {
    rmSync(ymlPath);
    return true;
  }
  return false;
}

export function loadFlows(opts: AssetLoadOptions): Flow[] {
  const presetsDir = resolvePresetsDir(opts.presetsDir);
  const homeDir = resolveSimpleFlowHome(opts.homeDir);
  const byId = new Map<string, Flow>();
  const exts = [".sf", ".yaml", ".yml", ".json"];

  for (const file of readFilesByExts(join(presetsDir, "flows"), exts)) {
    const flow = parseFlowFile(file, "preset");
    byId.set(flow.id, flow);
  }

  const globalFlowsDir = join(homeDir, "flows");
  const projectFlowsDir = join(resolve(opts.cwd), ".simpleflow", "flows");

  if (resolve(globalFlowsDir) !== resolve(projectFlowsDir)) {
    for (const file of readFilesByExts(globalFlowsDir, exts)) {
      const flow = parseFlowFile(file, "global");
      byId.set(flow.id, flow);
    }
  }

  for (const file of readFilesByExts(projectFlowsDir, exts)) {
    const flow = parseFlowFile(file, "project");
    byId.set(flow.id, flow);
  }

  return [...byId.values()];
}

export function loadFlowByRef(flowRef: string, opts: AssetLoadOptions): Flow {
  const directPath = resolve(opts.cwd, flowRef);
  if (existsSync(directPath)) {
    return parseFlowFile(directPath, "file");
  }
  if (existsSync(flowRef)) {
    return parseFlowFile(resolve(flowRef), "file");
  }

  const all = loadFlows(opts);
  const found = all.find((f) => f.id === flowRef);
  if (!found) {
    const known = all.map((f) => f.id).join(", ");
    throw new Error(`Flow '${flowRef}' not found as file or preset/global/project flow. Available: [${known}].`);
  }
  return found;
}

export function saveUserFlow(
  cwd: string,
  input: { script?: string; flow?: Flow },
  availableLenses?: Lens[],
  opts?: AssetScopeWriteOptions
): Flow {
  let flow: Flow;
  let scriptToWrite: string;

  if (input.script !== undefined) {
    flow = parseFlowScript(input.script);
    scriptToWrite = input.script.trimEnd() + "\n";
  } else if (input.flow) {
    flow = FlowSchema.parse(input.flow);
    scriptToWrite = formatFlowScript(flow);
  } else {
    throw new Error("saveUserFlow requires either 'script' or 'flow'.");
  }

  const validation = validateFlowGraph(flow, availableLenses);
  if (!validation.ok) {
    throw new Error(`Flow validation failed:\n- ${validation.errors.join("\n- ")}`);
  }

  const { dir: baseDir, source } = resolveScopeBaseDir(cwd, opts);
  const dir = join(baseDir, "flows");
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, `${flow.id}.sf`);
  writeFileSync(filePath, scriptToWrite, "utf8");
  return { ...flow, source, filePath, rawScript: scriptToWrite };
}

export function deleteUserFlow(cwd: string, flowId: string, opts?: AssetScopeWriteOptions): boolean {
  const safe = flowId.replace(/[^a-z0-9-_]/gi, "");
  const { dir: baseDir } = resolveScopeBaseDir(cwd, opts);
  for (const ext of [".sf", ".yaml", ".yml"]) {
    const candidate = join(baseDir, "flows", `${safe}${ext}`);
    if (existsSync(candidate)) {
      rmSync(candidate);
      return true;
    }
  }
  return false;
}

export function bundleFlowWithLenses(flow: Flow, availableLenses: Lens[]): string {
  const lensMap = new Map<string, InlineLens>();
  for (const l of availableLenses) {
    lensMap.set(l.id, {
      id: l.id,
      name: l.name,
      tags: l.tags,
      description: l.description,
      prompt: l.prompt,
    });
  }
  for (const il of flow.inlineLenses ?? []) {
    lensMap.set(il.id, il);
  }

  const referencedIds = new Set<string>(flow.lenses ?? []);
  for (const node of flow.nodes) {
    for (const lid of node.lenses ?? []) {
      referencedIds.add(lid);
    }
  }

  const inlineLenses: InlineLens[] = [];
  for (const id of referencedIds) {
    const found = lensMap.get(id);
    if (found) {
      inlineLenses.push(found);
    }
  }

  return formatFlowScript({
    ...flow,
    inlineLenses,
  });
}

export function validateFlowDefinition(
  flow: Flow,
  availableLenses?: Lens[]
): FlowValidationResult {
  return validateFlowGraph(flow, availableLenses);
}

function readRawConfigObject(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const parsed = YAML.parse(readFileSync(file, "utf8")) as unknown;
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid config file '${file}': expected a YAML mapping object.`);
  }
  return parsed as Record<string, unknown>;
}

function mergeRawProviderConfigs(
  baseProviders: unknown,
  overrideProviders: unknown
): Record<string, unknown> {
  const base =
    baseProviders && typeof baseProviders === "object" && !Array.isArray(baseProviders)
      ? (baseProviders as Record<string, unknown>)
      : {};
  const over =
    overrideProviders && typeof overrideProviders === "object" && !Array.isArray(overrideProviders)
      ? (overrideProviders as Record<string, unknown>)
      : {};

  const merged: Record<string, unknown> = { ...base };
  for (const [id, overVal] of Object.entries(over)) {
    const baseVal = base[id];
    if (
      baseVal &&
      overVal &&
      typeof baseVal === "object" &&
      typeof overVal === "object" &&
      !Array.isArray(baseVal) &&
      !Array.isArray(overVal)
    ) {
      const b = baseVal as Record<string, unknown>;
      const o = overVal as Record<string, unknown>;
      // Full replace if tier or kind changes; otherwise shallow merge (arrays replace cleanly)
      if ((o.tier && b.tier && o.tier !== b.tier) || (o.kind && b.kind && o.kind !== b.kind)) {
        merged[id] = { ...o };
      } else {
        merged[id] = { ...b, ...o };
      }
    } else {
      merged[id] = overVal;
    }
  }
  return merged;
}

export function loadConfig(cwd: string, opts?: { homeDir?: string }): SimpleFlowConfig {
  const globalFile = join(resolveSimpleFlowHome(opts?.homeDir), "config.yaml");
  const projectFile = join(resolve(cwd), ".simpleflow", "config.yaml");

  const globalRaw = resolve(globalFile) !== resolve(projectFile) ? readRawConfigObject(globalFile) : {};
  const projectRaw = readRawConfigObject(projectFile);

  const mergedRaw: Record<string, unknown> = {
    ...globalRaw,
    ...projectRaw,
    providers: mergeRawProviderConfigs(globalRaw.providers, projectRaw.providers),
  };

  return SimpleFlowConfigSchema.parse(mergedRaw);
}

export function loadScopedRawConfig(
  cwd: string,
  opts?: AssetScopeWriteOptions
): Record<string, unknown> {
  const { dir } = resolveScopeBaseDir(cwd, opts);
  return readRawConfigObject(join(dir, "config.yaml"));
}

export function saveConfig(
  cwd: string,
  configInput: SimpleFlowConfig,
  opts?: AssetScopeWriteOptions
): SimpleFlowConfig {
  const config = SimpleFlowConfigSchema.parse(configInput);
  const { dir } = resolveScopeBaseDir(cwd, opts);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "config.yaml");
  writeFileSync(file, YAML.stringify(config), "utf8");
  return config;
}
