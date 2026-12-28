import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  canReachViaControl,
  extractReferencedStepIds,
  isControlEdge,
  loadConfig,
  loadFlowByRef,
  loadFlows,
  loadLensesForFlow,
  ProviderRegistry,
  resolveEffectiveAccess,
  resolvePresetsDir,
  resolveSimpleFlowHome,
  computeFileSha256,
  renderTemplate,
  resolveCheckScriptPath,
  validateFlowGraph,
  type CliEnvelope,
  type Flow,
  type Lens,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";

export interface LintFinding {
  severity: "error" | "warning";
  code: string;
  flowId?: string;
  nodeId?: string;
  filePath?: string;
  message: string;
}

const PROMPT_CHAR_BUDGET = 4000;
const LENS_STACK_CHAR_BUDGET = 12000;

function collectRawAssetIds(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => exts.some((e) => f.endsWith(e)))
    .map((f) => f.replace(/\.[^.]+$/, ""));
}

function listPackDirs(baseDir: string, subdir: "flows" | "lenses"): Array<{ pack: string; dir: string }> {
  const packsRoot = join(baseDir, "packs");
  if (!existsSync(packsRoot)) return [];
  return readdirSync(packsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({ pack: d.name, dir: join(packsRoot, d.name, subdir) }))
    .filter((item) => existsSync(item.dir));
}

function collectDuplicateWarnings(cwd: string): LintFinding[] {
  const findings: LintFinding[] = [];
  const homeDir = resolveSimpleFlowHome();
  const presetsDir = resolvePresetsDir();
  const projectBase = join(cwd, ".simpleflow");
  const seenFlows = new Map<string, string>();
  const seenLenses = new Map<string, string>();
  const flowExts = [".sf", ".yaml", ".yml", ".json"];
  const lensExts = [".yaml", ".yml"];

  const record = (map: Map<string, string>, kind: "flow" | "lens", id: string, scope: string) => {
    const prev = map.get(id);
    if (prev && prev !== scope) {
      findings.push({
        severity: "warning",
        code: "DUPLICATE_ID_OVERRIDE",
        message: `${kind === "flow" ? "Flow" : "Lens"} '${id}' in ${scope} overrides ${prev}.`,
      });
    }
    map.set(id, scope);
  };

  for (const id of collectRawAssetIds(join(presetsDir, "flows"), flowExts)) {
    record(seenFlows, "flow", id, "preset");
  }
  for (const id of collectRawAssetIds(join(homeDir, "flows"), flowExts)) {
    record(seenFlows, "flow", id, "global");
  }
  for (const { pack, dir } of listPackDirs(homeDir, "flows")) {
    for (const id of collectRawAssetIds(dir, flowExts)) {
      record(seenFlows, "flow", id, `global:${pack}`);
    }
  }
  for (const id of collectRawAssetIds(join(projectBase, "flows"), flowExts)) {
    record(seenFlows, "flow", id, "project");
  }
  for (const { pack, dir } of listPackDirs(projectBase, "flows")) {
    for (const id of collectRawAssetIds(dir, flowExts)) {
      record(seenFlows, "flow", id, `project:${pack}`);
    }
  }

  for (const id of collectRawAssetIds(join(presetsDir, "lenses"), lensExts)) {
    record(seenLenses, "lens", id, "preset");
  }
  for (const id of collectRawAssetIds(join(homeDir, "lenses"), lensExts)) {
    record(seenLenses, "lens", id, "global");
  }
  for (const { pack, dir } of listPackDirs(homeDir, "lenses")) {
    for (const id of collectRawAssetIds(dir, lensExts)) {
      record(seenLenses, "lens", id, `global:${pack}`);
    }
  }
  for (const id of collectRawAssetIds(join(projectBase, "lenses"), lensExts)) {
    record(seenLenses, "lens", id, "project");
  }
  for (const { pack, dir } of listPackDirs(projectBase, "lenses")) {
    for (const id of collectRawAssetIds(dir, lensExts)) {
      record(seenLenses, "lens", id, `project:${pack}`);
    }
  }

  return findings;
}

function lintFlow(
  flow: Flow,
  lenses: Lens[],
  registry: ProviderRegistry,
  defaultCodingProvider: string,
  defaultDecisionProvider: string,
  cwd: string
): LintFinding[] {
  const findings: LintFinding[] = [];
  const res = validateFlowGraph(flow, lenses);
  if (!res.ok) {
    for (const err of res.errors) {
      findings.push({ severity: "error", code: "FLOW_VALIDATION", flowId: flow.id, filePath: flow.filePath, message: err });
    }
  }
  for (const warn of res.warnings) {
    findings.push({
      severity: "warning",
      code: warn.code ?? "FLOW_WARNING",
      flowId: flow.id,
      filePath: flow.filePath,
      message: warn.message,
    });
  }

  for (const node of flow.nodes) {
    if (node.kind !== "check" || !node.cmd || node.cmd.length === 0) continue;
    const tmplCtx = flow.pack
      ? { pack: { name: flow.pack, resources: flow.resourcesDir ?? "" } }
      : {};
    const rendered = node.cmd.map((arg) => renderTemplate(arg, tmplCtx));
    const hasDynamicVars = node.cmd.some((arg) => {
      const stripped = arg.replace(/\{\{\s*pack\.(name|resources)\s*\}\}/g, "");
      return /\{\{[^}]+\}\}/.test(stripped);
    });
    if (hasDynamicVars) continue;
    const scriptPath = resolveCheckScriptPath(rendered, cwd);
    const usesPackResources = node.cmd.some((arg) => /\{\{\s*pack\.resources\s*\}\}/.test(arg));
    if (node.sha256 || usesPackResources) {
      if (!scriptPath) {
        findings.push({
          severity: "error",
          code: "CHECK_SCRIPT_MISSING",
          flowId: flow.id,
          filePath: flow.filePath,
          message: `Check node '${node.id}' script file could not be resolved from cmd.`,
        });
      } else if (node.sha256) {
        const actualSha = computeFileSha256(scriptPath);
        if (actualSha.toLowerCase() !== node.sha256.toLowerCase()) {
          findings.push({
            severity: "error",
            code: "CHECK_SHA256_MISMATCH",
            flowId: flow.id,
            filePath: flow.filePath,
            message: `Check node '${node.id}' sha256 mismatch for '${scriptPath}': expected ${node.sha256}, got ${actualSha}.`,
          });
        }
      }
    }
  }

  const nodeIds = new Set(flow.nodes.map((n) => n.id));
  const nodeOrder = new Map(flow.nodes.map((n, idx) => [n.id, idx]));
  const controlEdges = flow.edges.filter((e) => isControlEdge(e));
  const controlAdj = new Map<string, string[]>();
  const controlInDegree = new Map<string, number>(flow.nodes.map((n) => [n.id, 0]));
  for (const edge of controlEdges) {
    const list = controlAdj.get(edge.from) ?? [];
    list.push(edge.to);
    controlAdj.set(edge.from, list);
    controlInDegree.set(edge.to, (controlInDegree.get(edge.to) ?? 0) + 1);
  }

  // Detect loop back-edges whose cycle lacks a `max=` bound or clear exit guard
  for (const edge of controlEdges) {
    const fromIdx = nodeOrder.get(edge.from) ?? 0;
    const toIdx = nodeOrder.get(edge.to) ?? 0;
    const isBackEdge =
      edge.from === edge.to || (toIdx <= fromIdx && canReachViaControl(controlAdj, edge.to, edge.from));
    if (!isBackEdge) continue;

    // Collect all nodes that lie on any directed path from edge.to back to edge.from
    const cycleNodes = new Set<string>([edge.from, edge.to]);
    const queue = [edge.to];
    const visited = new Set<string>([edge.to]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of controlAdj.get(cur) ?? []) {
        if (!visited.has(nxt) && (nxt === edge.from || canReachViaControl(controlAdj, nxt, edge.from))) {
          visited.add(nxt);
          cycleNodes.add(nxt);
          if (nxt !== edge.from) queue.push(nxt);
        }
      }
    }

    const cycleEdges = controlEdges.filter((e) => cycleNodes.has(e.from) && cycleNodes.has(e.to));
    const hasMaxBound = cycleEdges.some((e) => Boolean(e.max));
    const hasExitGuard =
      cycleEdges.some((e) => Boolean(e.when)) ||
      controlEdges.some((e) => cycleNodes.has(e.from) && !cycleNodes.has(e.to));

    if (!hasMaxBound) {
      findings.push({
        severity: "warning",
        code: "LOOP_BACKEDGE_MISSING_MAX",
        flowId: flow.id,
        filePath: flow.filePath,
        message: `Loop back-edge '${edge.from} -> ${edge.to}' has no 'max=' bound on its cycle.`,
      });
    }
    if (!hasExitGuard) {
      findings.push({
        severity: "warning",
        code: "LOOP_BACKEDGE_NO_EXIT",
        flowId: flow.id,
        filePath: flow.filePath,
        message: `Loop back-edge '${edge.from} -> ${edge.to}' has no 'when' guard or exit branch.`,
      });
    }
  }

  // Detect unreachable/dead nodes when the flow has at least one control entry node
  const entryNodes = flow.nodes.filter((n) => (controlInDegree.get(n.id) ?? 0) === 0);
  if (entryNodes.length > 0 && flow.nodes.length > 1) {
    const reachable = new Set<string>(entryNodes.map((n) => n.id));
    const queue = entryNodes.map((n) => n.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of controlAdj.get(cur) ?? []) {
        if (!reachable.has(nxt)) {
          reachable.add(nxt);
          queue.push(nxt);
        }
      }
    }
    for (const node of flow.nodes) {
      if (!reachable.has(node.id)) {
        findings.push({
          severity: "warning",
          code: "UNREACHABLE_NODE",
          flowId: flow.id,
          nodeId: node.id,
          filePath: flow.filePath,
          message: `Node '${node.id}' is not reachable from any entry node via control edges.`,
        });
      }
    }
  }

  const lensById = new Map<string, Lens>([
    ...lenses.map((l) => [l.id, l] as const),
    ...(flow.inlineLenses ?? []).map(
      (il) =>
        [
          il.id,
          { id: il.id, name: il.name, tags: il.tags, description: il.description, prompt: il.prompt },
        ] as const
    ),
  ]);

  const effectiveCoding = flow.default_coding_provider ?? defaultCodingProvider;
  const effectiveDecision = flow.default_decision_provider ?? defaultDecisionProvider;

  for (const node of flow.nodes) {
    for (const refStepId of [
      ...extractReferencedStepIds(node.prompt),
      ...extractReferencedStepIds(node.inject),
    ]) {
      if (!nodeIds.has(refStepId)) {
        findings.push({
          severity: "error",
          code: "UNDEFINED_TEMPLATE_REF",
          flowId: flow.id,
          nodeId: node.id,
          filePath: flow.filePath,
          message: `Node '${node.id}' references undefined step '{{steps.${refStepId}...}}'.`,
        });
      }
    }

    const providerId =
      node.provider ??
      (node.kind === "synthesize" || node.kind === "gate" ? effectiveDecision : effectiveCoding);
    let access: ReturnType<typeof resolveEffectiveAccess>;
    try {
      access = resolveEffectiveAccess(node);
    } catch {
      access = undefined;
    }
    if (node.kind !== "gate" && access && registry.has(providerId)) {
      const driver = registry.get(providerId);
      if (driver.validateAccess) {
        try {
          driver.validateAccess(access);
        } catch (err) {
          findings.push({
            severity: "error",
            code: "ACCESS_CONFLICT",
            flowId: flow.id,
            nodeId: node.id,
            filePath: flow.filePath,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const promptLen = (node.prompt ?? "").length;
    if (promptLen > PROMPT_CHAR_BUDGET) {
      findings.push({
        severity: "warning",
        code: "OVERSIZED_PROMPT",
        flowId: flow.id,
        nodeId: node.id,
        filePath: flow.filePath,
        message: `Node '${node.id}' prompt is ${promptLen} chars (budget ${PROMPT_CHAR_BUDGET}).`,
      });
    }

    const combinedLensIds = [...new Set([...flow.lenses, ...node.lenses])];
    const lensChars = combinedLensIds.reduce((sum, id) => sum + (lensById.get(id)?.prompt.length ?? 0), 0);
    if (lensChars > LENS_STACK_CHAR_BUDGET) {
      findings.push({
        severity: "warning",
        code: "OVERSIZED_LENS_STACK",
        flowId: flow.id,
        nodeId: node.id,
        filePath: flow.filePath,
        message: `Node '${node.id}' stacked lenses total ${lensChars} chars (budget ${LENS_STACK_CHAR_BUDGET}).`,
      });
    }
  }

  return findings;
}

export function handleLint(parsed: ParsedArgs): { exitCode: number; envelope: CliEnvelope; humanText: string } {
  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const explicitAll = getBoolFlag(parsed.flags, "all");
  if (explicitAll && parsed.positionals.length > 0) {
    throw new Error("Cannot combine '--all' with explicit flow path(s) for command 'lint'. Run 'simpleflow lint --help' for usage.");
  }
  const lintAll = explicitAll || parsed.positionals.length === 0;
  const config = loadConfig(cwd);
  const registry = new ProviderRegistry(config);
  const findings: LintFinding[] = [];

  if (lintAll) {
    findings.push(...collectDuplicateWarnings(cwd));
    for (const flow of loadFlows({ cwd })) {
      const flowLenses = loadLensesForFlow(flow, { cwd });
      findings.push(
        ...lintFlow(flow, flowLenses, registry, config.defaultCodingProvider, config.defaultDecisionProvider, cwd)
      );
    }
  } else {
    for (const target of parsed.positionals) {
      try {
        const flow = loadFlowByRef(target, { cwd });
        const flowLenses = loadLensesForFlow(flow, { cwd });
        findings.push(
          ...lintFlow(flow, flowLenses, registry, config.defaultCodingProvider, config.defaultDecisionProvider, cwd)
        );
      } catch (err) {
        findings.push({
          severity: "error",
          code: "PARSE_ERROR",
          filePath: target,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const errors = findings.filter((f) => f.severity === "error");
  const warnings = findings.filter((f) => f.severity === "warning");
  const ok = errors.length === 0;

  const lines = [
    `SimpleFlow Lint: ${ok ? "PASS" : "FAIL"} (${errors.length} error(s), ${warnings.length} warning(s))`,
    ...findings.map(
      (f) =>
        `  [${f.severity.toUpperCase()}] ${f.code}${f.flowId ? ` (${f.flowId}${f.nodeId ? `.${f.nodeId}` : ""})` : ""}: ${f.message}`
    ),
  ];

  return {
    exitCode: ok ? 0 : 1,
    envelope: {
      ok,
      data: {
        errorCount: errors.length,
        warningCount: warnings.length,
        findings,
      },
    },
    humanText: lines.join("\n"),
  };
}
