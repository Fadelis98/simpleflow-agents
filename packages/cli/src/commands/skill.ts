import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { locatePresetsDir, type CliEnvelope } from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";
import { resolveSkillFile } from "./env-probe.js";

const SKILL_NAME = "simpleflow-orchestrator";

type SkillTarget = "claude" | "codex" | "antigravity" | "agents" | "custom";
export type SkillInstallMode = "on-demand" | "proactive";

const PROACTIVE_DESCRIPTION =
  "Proactively orchestrate complex multi-stage software engineering tasks, cross-vendor clean-room reviews (`antigravity` + `codex` + `claude`), autonomous check-review-fix convergence, reusable Lens audits, pausable Gate checkpoints, and general delegation to external coding agents (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`) via SimpleFlow (`simpleflow run` / `simpleflow call`). Prefer using SimpleFlow whenever independent verification, multi-perspective review, structured control flow, or delegating work to external coding agents outperforms a single-agent loop.";

const PROACTIVE_CALLOUT = [
  "## Proactive Orchestration Policy",
  "",
  "Evaluate non-trivial engineering, review, architecture-decision, or external-agent delegation requests for SimpleFlow fit before falling back to a single-agent loop:",
  "- Use a `.sf` preset or custom graph (`simpleflow run`) whenever the task benefits from independent multi-lens/cross-vendor review, bounded convergence loops, or Human Gate checkpoints.",
  "- Use `simpleflow call <agent|synthesize>` when dispatching a focused single step to an external coding agent (`claude`, `codex`, `pi`, `antigravity`, `dsh`, `qwen`) with persisted logs and Lens injection.",
  "- Keep trivial single-file edits or quick Q&A in your normal loop; never force a heavy workflow when a direct answer is clearly simpler.",
].join("\n");

export function renderSkillContent(rawSkillMarkdown: string, mode: SkillInstallMode): string {
  if (mode === "on-demand") return rawSkillMarkdown;

  const updatedFrontmatter = rawSkillMarkdown.replace(
    /^description:\s*.*$/m,
    `description: ${PROACTIVE_DESCRIPTION}`
  );
  return updatedFrontmatter.replace(
    /^# SimpleFlow Orchestrator\r?\n/m,
    `# SimpleFlow Orchestrator (Proactive Mode)\n\n${PROACTIVE_CALLOUT}\n\n`
  );
}

function parseSkillMode(raw: string | undefined): SkillInstallMode {
  const value = (raw ?? "on-demand").toLowerCase();
  if (value === "on-demand" || value === "passive") return "on-demand";
  if (value === "proactive" || value === "auto") return "proactive";
  throw new Error(`Invalid --mode '${raw}'. Supported modes: on-demand, proactive.`);
}

function parseSkillTarget(raw: string | undefined): SkillTarget {
  const value = (raw ?? "claude").toLowerCase();
  if (value === "agy") return "antigravity";
  if (value === "claude" || value === "codex" || value === "antigravity" || value === "agents" || value === "custom") {
    return value;
  }
  throw new Error(
    `Invalid --target '${value}'. Supported targets: claude, codex, antigravity (alias: agy), agents, custom.`
  );
}

function resolveInstallDir(
  target: SkillTarget,
  scope: "global" | "project",
  cwd: string,
  customDir?: string
): string {
  if (target === "custom") {
    if (!customDir) {
      throw new Error("Target 'custom' requires `--dir <path>`.");
    }
    return join(resolve(customDir), SKILL_NAME);
  }

  const base = scope === "global" ? homedir() : cwd;
  switch (target) {
    case "claude":
      return join(base, ".claude", "skills", SKILL_NAME);
    case "codex":
      return join(base, ".codex", "skills", SKILL_NAME);
    case "antigravity":
      return scope === "global"
        ? join(homedir(), ".gemini", "config", "skills", SKILL_NAME)
        : join(cwd, ".agents", "skills", SKILL_NAME);
    case "agents":
      return join(base, ".agents", "skills", SKILL_NAME);
  }
}

function collectFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...collectFilesRecursive(full));
    } else if (st.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export function handleSkill(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const action = parsed.positionals[0] ?? "path";
  if (!["path", "print", "install"].includes(action)) {
    throw new Error(`Unknown skill action '${action}'. Use one of: path, print, install.`);
  }

  const allowedByAction: Record<string, ReadonlySet<string>> = {
    path: new Set(["help", "json"]),
    print: new Set(["help", "json", "mode"]),
    install: new Set(["help", "json", "mode", "cwd", "target", "scope", "global", "project", "dir", "force", "dry-run"]),
  };
  const allowedFlags = allowedByAction[action]!;
  for (const key of Object.keys(parsed.flags)) {
    if (!allowedFlags.has(key)) {
      throw new Error(
        `Option '--${key}' is not supported for 'simpleflow skill ${action}'. Run 'simpleflow skill --help' for usage.`
      );
    }
  }

  const sourcePath = resolveSkillFile();
  if (!sourcePath) {
    throw new Error(
      "Bundled simpleflow-orchestrator SKILL.md was not found. Ensure skills/simpleflow-orchestrator/SKILL.md exists."
    );
  }
  const sourceDir = dirname(sourcePath);
  const mode = parseSkillMode(getStringFlag(parsed.flags, "mode"));

  if (action === "path") {
    return {
      exitCode: 0,
      envelope: { ok: true, data: { skill: SKILL_NAME, path: sourcePath, dir: sourceDir } },
      humanText: sourcePath,
    };
  }

  if (action === "print") {
    const content = renderSkillContent(readFileSync(sourcePath, "utf8"), mode);
    return {
      exitCode: 0,
      envelope: { ok: true, data: { skill: SKILL_NAME, mode, path: sourcePath, dir: sourceDir, content } },
      humanText: content,
    };
  }

  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const target = parseSkillTarget(getStringFlag(parsed.flags, "target"));

  const explicitScope = getStringFlag(parsed.flags, "scope");
  const useProject = getBoolFlag(parsed.flags, "project");
  const useGlobal = getBoolFlag(parsed.flags, "global");
  if (useProject && useGlobal) {
    throw new Error("Specify either --global or --project, not both.");
  }

  let scope: "global" | "project" = target === "agents" ? "project" : "global";
  if (useProject || explicitScope === "project") scope = "project";
  else if (useGlobal || explicitScope === "global") scope = "global";
  else if (explicitScope && explicitScope !== "global" && explicitScope !== "project") {
    throw new Error(`Invalid --scope '${explicitScope}'. Use 'global' or 'project'.`);
  }

  const customDir = getStringFlag(parsed.flags, "dir");
  const force = getBoolFlag(parsed.flags, "force");
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const destDir = resolveInstallDir(target, scope, cwd, customDir);
  const destPath = join(destDir, "SKILL.md");
  const alreadyExists = existsSync(destPath);

  if (alreadyExists && !force && !dryRun) {
    throw new Error(
      `Skill already exists at ${destPath}. Re-run with --force to overwrite.`
    );
  }

  // 1. All bundled skill files (SKILL.md + references/*.md)
  const skillFiles = collectFilesRecursive(sourceDir).map((src) => ({
    src,
    rel: relative(sourceDir, src),
    dest: join(destDir, relative(sourceDir, src)),
  }));

  // 2. Materialize read-only copies of preset flows into <destDir>/examples/*.sf (SSOT stays in presets/flows/)
  const presetsDir = locatePresetsDir();
  const presetFlowsDir = presetsDir ? join(presetsDir, "flows") : undefined;
  const exampleFiles =
    presetFlowsDir && existsSync(presetFlowsDir)
      ? readdirSync(presetFlowsDir)
          .filter((f) => f.endsWith(".sf"))
          .sort()
          .map((f) => ({
            src: join(presetFlowsDir, f),
            rel: join("examples", f),
            dest: join(destDir, "examples", f),
          }))
      : [];

  if (!dryRun) {
    for (const managedSubdir of ["references", "examples"]) {
      const targetSubdir = join(destDir, managedSubdir);
      if (existsSync(targetSubdir)) {
        rmSync(targetSubdir, { recursive: true, force: true });
      }
    }
    for (const item of skillFiles) {
      mkdirSync(dirname(item.dest), { recursive: true });
      if (item.rel === "SKILL.md") {
        const rendered = renderSkillContent(readFileSync(item.src, "utf8"), mode);
        writeFileSync(item.dest, rendered, "utf8");
      } else {
        copyFileSync(item.src, item.dest);
      }
    }
    for (const item of exampleFiles) {
      mkdirSync(dirname(item.dest), { recursive: true });
      copyFileSync(item.src, item.dest);
    }
  }

  return {
    exitCode: 0,
    envelope: {
      ok: true,
      data: {
        dryRun,
        skill: SKILL_NAME,
        mode,
        target,
        scope,
        sourcePath,
        sourceDir,
        destPath,
        destDir,
        alreadyExists,
        overwrote: !dryRun && alreadyExists && force,
        files: skillFiles.map((f) => f.rel),
        materializedExamples: exampleFiles.map((f) => f.rel),
      },
    },
    humanText: dryRun
      ? `[SIMPLEFLOW][DRY-RUN] Would install ${SKILL_NAME} skill (mode=${mode}, ${skillFiles.length} skill file(s) + ${exampleFiles.length} example flow(s)) to ${destDir}.`
      : `[SIMPLEFLOW][OK] Installed ${SKILL_NAME} skill (mode=${mode}, ${skillFiles.length} skill file(s) + ${exampleFiles.length} example flow(s)) to ${destDir}.`,
  };
}
