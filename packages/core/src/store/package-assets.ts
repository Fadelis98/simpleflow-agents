import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

function walkUpCandidates(startDir: string, relCandidates: string[], maxDepth = 8): string | undefined {
  let current = resolve(startDir);
  for (let i = 0; i <= maxDepth; i += 1) {
    for (const rel of relCandidates) {
      const candidate = join(current, rel);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

export function resolvePackageRoot(opts?: {
  startDir?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = opts?.env ?? process.env;
  if (env.SIMPLEFLOW_ROOT?.trim()) {
    const explicit = resolve(env.SIMPLEFLOW_ROOT.trim());
    if (existsSync(explicit)) return explicit;
  }
  const startDir = opts?.startDir ?? MODULE_DIR;
  const marker = walkUpCandidates(startDir, [
    "release-manifest.json",
    "pnpm-workspace.yaml",
    join("presets", "lenses"),
  ]);
  if (!marker) return undefined;
  if (marker.endsWith(join("presets", "lenses"))) {
    return dirname(dirname(marker));
  }
  return dirname(marker);
}

export function locatePresetsDir(opts?: {
  override?: string;
  startDir?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = opts?.env ?? process.env;
  const isValidPresets = (dir: string): boolean =>
    existsSync(join(dir, "lenses")) && existsSync(join(dir, "flows"));

  if (opts?.override?.trim()) {
    const explicit = resolve(opts.override.trim());
    return isValidPresets(explicit) ? explicit : undefined;
  }
  if (env.SIMPLEFLOW_PRESETS_DIR?.trim()) {
    const fromEnv = resolve(env.SIMPLEFLOW_PRESETS_DIR.trim());
    return isValidPresets(fromEnv) ? fromEnv : undefined;
  }

  const root = resolvePackageRoot({ startDir: opts?.startDir, env });
  if (root) {
    const candidate = join(root, "presets");
    if (isValidPresets(candidate)) return candidate;
  }

  const found = walkUpCandidates(opts?.startDir ?? MODULE_DIR, [join("presets", "lenses")]);
  if (found) {
    const candidate = dirname(found);
    if (isValidPresets(candidate)) return candidate;
  }
  return undefined;
}

export function resolveWebDistDir(opts?: {
  override?: string;
  startDir?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = opts?.env ?? process.env;
  if (opts?.override?.trim()) {
    const explicit = resolve(opts.override.trim());
    return existsSync(join(explicit, "index.html")) ? explicit : undefined;
  }
  if (env.SIMPLEFLOW_WEB_DIST_DIR?.trim()) {
    const fromEnv = resolve(env.SIMPLEFLOW_WEB_DIST_DIR.trim());
    return existsSync(join(fromEnv, "index.html")) ? fromEnv : undefined;
  }

  const root = resolvePackageRoot({ startDir: opts?.startDir, env });
  if (root) {
    for (const rel of [join("packages", "web", "dist"), join("web", "dist")]) {
      const candidate = join(root, rel);
      if (existsSync(join(candidate, "index.html"))) return candidate;
    }
  }

  const indexFile = walkUpCandidates(opts?.startDir ?? MODULE_DIR, [
    join("packages", "web", "dist", "index.html"),
    join("web", "dist", "index.html"),
  ]);
  return indexFile ? dirname(indexFile) : undefined;
}

export function resolveServerEntry(opts?: {
  startDir?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = opts?.env ?? process.env;
  if (env.SIMPLEFLOW_SERVER_ENTRY?.trim()) {
    const fromEnv = resolve(env.SIMPLEFLOW_SERVER_ENTRY.trim());
    if (existsSync(fromEnv)) return fromEnv;
  }

  const root = resolvePackageRoot({ startDir: opts?.startDir, env });
  if (root) {
    for (const rel of [join("packages", "server", "dist", "index.js"), join("server", "dist", "index.js")]) {
      const candidate = join(root, rel);
      if (existsSync(candidate)) return candidate;
    }
  }

  return walkUpCandidates(opts?.startDir ?? MODULE_DIR, [
    join("packages", "server", "dist", "index.js"),
    join("server", "dist", "index.js"),
  ]);
}

export function resolveSkillFile(opts?: {
  startDir?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = opts?.env ?? process.env;
  const rel = join("skills", "simpleflow-orchestrator", "SKILL.md");
  const root = resolvePackageRoot({ startDir: opts?.startDir, env });
  if (root) {
    const candidate = join(root, rel);
    if (existsSync(candidate)) return candidate;
  }
  return walkUpCandidates(opts?.startDir ?? MODULE_DIR, [rel]);
}

export function isLoopbackHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split(".").every((octet) => Number(octet) <= 255);
  }
  return false;
}

export function formatHttpOrigin(host: string, port: number): string {
  const trimmed = host.trim();
  const displayHost =
    trimmed.includes(":") && !trimmed.startsWith("[") && !trimmed.endsWith("]")
      ? `[${trimmed}]`
      : trimmed;
  return `http://${displayHost}:${port}`;
}
