import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import YAML from "yaml";
import {
  FlowSchema,
  LensSchema,
  SimpleFlowConfigSchema,
  type AssetScope,
  type Flow,
  type InlineLens,
  type Lens,
  type RunState,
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

export interface PackMetadata {
  pack: string;
  resourcesDir: string;
}

export function derivePackMetadataFromFlowPath(flowFilePath: string | undefined): PackMetadata | undefined {
  if (!flowFilePath?.trim()) return undefined;
  const resolved = resolve(flowFilePath);
  const flowsDir = dirname(resolved);
  if (basename(flowsDir) !== "flows") return undefined;
  const packDir = dirname(flowsDir);
  const pack = basename(packDir);
  const packsDir = dirname(packDir);
  if (!pack || pack === "." || pack === ".." || basename(packsDir) !== "packs") {
    return undefined;
  }
  return {
    pack,
    resourcesDir: join(packDir, "resources"),
  };
}

export function applyRunFlowMetadata(
  flow: Flow,
  state: Pick<RunState, "flowFilePath" | "flowPack" | "flowResourcesDir">
): Flow {
  const derived =
    !state.flowPack || !state.flowResourcesDir
      ? derivePackMetadataFromFlowPath(state.flowFilePath)
      : undefined;
  const pack = state.flowPack ?? flow.pack ?? derived?.pack;
  const resourcesDir =
    state.flowResourcesDir ??
    flow.resourcesDir ??
    (derived && (!state.flowPack || derived.pack === state.flowPack)
      ? derived.resourcesDir
      : undefined);
  return {
    ...flow,
    ...(state.flowFilePath !== undefined ? { filePath: state.flowFilePath } : {}),
    ...(pack !== undefined ? { pack } : {}),
    ...(resourcesDir !== undefined ? { resourcesDir } : {}),
  };
}

function parseFlowFile(file: string, source: "preset" | "global" | "project" | "file"): Flow {
  const rawText = readFileSync(file, "utf8");
  const packMeta = derivePackMetadataFromFlowPath(file);
  if (file.endsWith(".sf")) {
    const flow = parseFlowScript(rawText);
    return {
      ...flow,
      source,
      filePath: file,
      rawScript: rawText,
      ...(packMeta ? { pack: packMeta.pack, resourcesDir: packMeta.resourcesDir } : {}),
    };
  }
  const rawObj = YAML.parse(rawText) as unknown;
  const flow = FlowSchema.parse(rawObj);
  return {
    ...flow,
    source,
    filePath: file,
    rawScript: formatFlowScript(flow),
    ...(packMeta ? { pack: packMeta.pack, resourcesDir: packMeta.resourcesDir } : {}),
  };
}

function resolveScopeBaseDir(cwd: string, opts?: AssetScopeWriteOptions): { dir: string; source: "global" | "project" } {
  const scope = opts?.scope ?? "project";
  if (scope === "global") {
    return { dir: resolveSimpleFlowHome(opts?.homeDir), source: "global" };
  }
  return { dir: join(resolve(cwd), ".simpleflow"), source: "project" };
}

function listPackSubdirs(baseDir: string, subdir: "lenses" | "flows"): Array<{ pack: string; dir: string }> {
  const packsRoot = join(baseDir, "packs");
  if (!existsSync(packsRoot)) return [];
  const entries = readdirSync(packsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  return entries
    .map((d) => ({ pack: d.name, dir: join(packsRoot, d.name, subdir) }))
    .filter((item) => existsSync(item.dir));
}

function readLensesFromDir(dir: string, source: "preset" | "global" | "project", pack?: string): Lens[] {
  const out: Lens[] = [];
  for (const file of readFilesByExts(dir, [".yaml", ".yml"])) {
    const raw = YAML.parse(readFileSync(file, "utf8")) as unknown;
    const lens = LensSchema.parse(raw);
    out.push({ ...lens, source, ...(pack ? { pack } : {}), filePath: file });
  }
  return out;
}

export function loadPackLensesForFlow(flow: Pick<Flow, "pack" | "resourcesDir">): Lens[] {
  if (!flow.pack || !flow.resourcesDir) return [];
  const packLensesDir = join(dirname(flow.resourcesDir), "lenses");
  return readLensesFromDir(packLensesDir, "project", flow.pack);
}

export function mergeFlowPackLenses(baseLenses: Lens[], flow: Pick<Flow, "pack" | "resourcesDir">): Lens[] {
  const packLenses = loadPackLensesForFlow(flow);
  if (packLenses.length === 0) return baseLenses;
  const byId = new Map<string, Lens>();
  for (const lens of baseLenses) byId.set(lens.id, lens);
  for (const lens of packLenses) {
    const existing = byId.get(lens.id);
    // Flow's own sibling pack lenses beat presets and other installed packs,
    // while standalone global/project lenses (pack === undefined) remain deliberate overrides.
    if (!existing || existing.source === "preset" || existing.pack !== undefined) {
      byId.set(lens.id, lens);
    }
  }
  return [...byId.values()];
}

export function loadLensesForFlow(
  flow: Pick<Flow, "pack" | "resourcesDir">,
  opts: AssetLoadOptions
): Lens[] {
  const presetsDir = resolvePresetsDir(opts.presetsDir);
  const homeDir = resolveSimpleFlowHome(opts.homeDir);
  const globalLensesDir = join(homeDir, "lenses");
  const projectLensesDir = join(resolve(opts.cwd), ".simpleflow", "lenses");
  const sameGlobalAndProject = resolve(globalLensesDir) === resolve(projectLensesDir);
  const byId = new Map<string, Lens>();

  // 1. Built-in presets
  for (const lens of readLensesFromDir(join(presetsDir, "lenses"), "preset")) {
    byId.set(lens.id, lens);
  }

  // 2. Installed packs (global, then project)
  if (!sameGlobalAndProject) {
    for (const { pack, dir } of listPackSubdirs(homeDir, "lenses")) {
      for (const lens of readLensesFromDir(dir, "global", pack)) {
        byId.set(lens.id, lens);
      }
    }
  }
  for (const { pack, dir } of listPackSubdirs(join(resolve(opts.cwd), ".simpleflow"), "lenses")) {
    for (const lens of readLensesFromDir(dir, "project", pack)) {
      byId.set(lens.id, lens);
    }
  }

  // 3. Flow's own sibling pack lenses beat presets and other installed packs
  for (const lens of loadPackLensesForFlow(flow)) {
    byId.set(lens.id, lens);
  }

  // 4. Standalone global overrides (deliberate user overrides)
  if (!sameGlobalAndProject) {
    for (const lens of readLensesFromDir(globalLensesDir, "global")) {
      byId.set(lens.id, lens);
    }
  }

  // 5. Standalone project overrides (highest precedence)
  for (const lens of readLensesFromDir(projectLensesDir, "project")) {
    byId.set(lens.id, lens);
  }

  return [...byId.values()];
}

export function loadLenses(opts: AssetLoadOptions): Lens[] {
  const presetsDir = resolvePresetsDir(opts.presetsDir);
  const homeDir = resolveSimpleFlowHome(opts.homeDir);
  const byId = new Map<string, Lens>();

  for (const lens of readLensesFromDir(join(presetsDir, "lenses"), "preset")) {
    byId.set(lens.id, lens);
  }

  const globalLensesDir = join(homeDir, "lenses");
  const projectLensesDir = join(resolve(opts.cwd), ".simpleflow", "lenses");

  if (resolve(globalLensesDir) !== resolve(projectLensesDir)) {
    for (const lens of readLensesFromDir(globalLensesDir, "global")) {
      byId.set(lens.id, lens);
    }
    for (const { pack, dir } of listPackSubdirs(homeDir, "lenses")) {
      for (const lens of readLensesFromDir(dir, "global", pack)) {
        byId.set(lens.id, lens);
      }
    }
  }

  for (const lens of readLensesFromDir(projectLensesDir, "project")) {
    byId.set(lens.id, lens);
  }
  for (const { pack, dir } of listPackSubdirs(join(resolve(opts.cwd), ".simpleflow"), "lenses")) {
    for (const lens of readLensesFromDir(dir, "project", pack)) {
      byId.set(lens.id, lens);
    }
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
    for (const { dir } of listPackSubdirs(homeDir, "flows")) {
      for (const file of readFilesByExts(dir, exts)) {
        const flow = parseFlowFile(file, "global");
        byId.set(flow.id, flow);
      }
    }
  }

  for (const file of readFilesByExts(projectFlowsDir, exts)) {
    const flow = parseFlowFile(file, "project");
    byId.set(flow.id, flow);
  }
  for (const { dir } of listPackSubdirs(join(resolve(opts.cwd), ".simpleflow"), "flows")) {
    for (const file of readFilesByExts(dir, exts)) {
      const flow = parseFlowFile(file, "project");
      byId.set(flow.id, flow);
    }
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
  const missingIds: string[] = [];
  for (const id of referencedIds) {
    const found = lensMap.get(id);
    if (found) {
      inlineLenses.push(found);
    } else {
      missingIds.push(id);
    }
  }
  if (missingIds.length > 0) {
    throw new Error(
      `Cannot bundle lenses for flow '${flow.id}': missing referenced lens(es): [${missingIds.join(", ")}].`
    );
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
