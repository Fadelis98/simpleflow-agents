import type { Flow, InlineLens, Lens } from "@simpleflow/core/contracts";

export type ResolvedLensOrigin = "preset" | "user" | "inline";

export function isUserOwnedSource(source?: string): boolean {
  return source === "user" || source === "project" || source === "global";
}

export interface ResolvedLens {
  id: string;
  name: string;
  tags: string[];
  description: string;
  prompt: string;
  i18n?: Lens["i18n"];
  origin: ResolvedLensOrigin;
  filePath?: string;
}

export function mergeFlowLenses(libraryLenses: Lens[], flow?: Flow): ResolvedLens[] {
  const byId = new Map<string, ResolvedLens>();
  for (const lens of libraryLenses) {
    byId.set(lens.id, {
      id: lens.id,
      name: lens.name,
      tags: lens.tags,
      description: lens.description,
      prompt: lens.prompt,
      i18n: lens.i18n,
      origin: isUserOwnedSource(lens.source) ? "user" : "preset",
      filePath: lens.filePath,
    });
  }
  for (const inline of flow?.inlineLenses ?? []) {
    byId.set(inline.id, {
      id: inline.id,
      name: inline.name,
      tags: inline.tags,
      description: inline.description,
      prompt: inline.prompt,
      origin: "inline",
    });
  }
  return [...byId.values()];
}

export function upsertInlineLensInFlow(flow: Flow, lens: InlineLens): Flow {
  const existing = flow.inlineLenses ?? [];
  const has = existing.some((item) => item.id === lens.id);
  const nextInline = has
    ? existing.map((item) => (item.id === lens.id ? lens : item))
    : [...existing, lens];
  return {
    ...flow,
    inlineLenses: nextInline,
  };
}

export function removeInlineLensFromFlow(flow: Flow, lensId: string): Flow {
  return {
    ...flow,
    inlineLenses: (flow.inlineLenses ?? []).filter((item) => item.id !== lensId),
  };
}

export function replaceLensOnNodeInFlow(
  flow: Flow,
  nodeId: string,
  oldLensId: string,
  newLensId: string
): Flow {
  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      if (node.id !== nodeId || node.kind === "gate" || node.kind === "check") return node;
      const cur = node.lenses ?? [];
      const replaced = cur.map((id) => (id === oldLensId ? newLensId : id));
      return {
        ...node,
        lenses: [...new Set(replaced)],
      };
    }),
  };
}

export function countLensUsageInFlows(lensId: string, flows: Flow[]): Flow[] {
  return flows.filter(
    (flow) =>
      (flow.lenses ?? []).includes(lensId) ||
      flow.nodes.some((node) => (node.lenses ?? []).includes(lensId))
  );
}

export function suggestForkLensId(baseId: string, takenIds: Set<string>): string {
  const clean = baseId.replace(/[^a-z0-9-_]/g, "-").replace(/^-+/, "") || "lens";
  let candidate = `${clean}-custom`;
  let idx = 2;
  while (takenIds.has(candidate)) {
    candidate = `${clean}-custom-${idx}`;
    idx += 1;
  }
  return candidate;
}
