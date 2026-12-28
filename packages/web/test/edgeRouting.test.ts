import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseFlowScript } from "@simpleflow/core/dsl";
import type { Flow } from "@simpleflow/core/contracts";
import { buildCanvasEdges, type CanvasEdgePalette } from "../src/utils/canvasEdges.js";
import {
  boxesOverlap,
  detectLayoutBackEdges,
  segmentIntersectsRect,
  type BoxRect,
  type Point,
  type Rect,
} from "../src/utils/edgeRouting.js";
import {
  computeGroupBoxes,
  computeLayout,
  estimateNodeHeight,
  getNodeSize,
  type LayoutDirection,
} from "../src/utils/graphLayout.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const PRESETS_DIR = path.join(REPO_ROOT, "presets/flows");

const TEST_PALETTE: CanvasEdgePalette = {
  edgeSelected: "#2563eb",
  edgeFired: "#16a34a",
  edgeBack: "#7c3aed",
  edgeDefault: "#94a3b8",
  labelTextSelected: "#1e3a8a",
  labelText: "#334155",
  labelBg: "#ffffff",
};

function loadPresetFlows(): Array<{ file: string; flow: Flow }> {
  const files = fs
    .readdirSync(PRESETS_DIR)
    .filter((f) => f.endsWith(".sf"))
    .sort();
  assert.ok(files.length >= 10, `Expected >= 10 preset flows, found ${files.length}`);
  return files.map((file) => {
    const raw = fs.readFileSync(path.join(PRESETS_DIR, file), "utf8");
    return { file, flow: parseFlowScript(raw) };
  });
}

function buildNodeRects(flow: Flow, direction: LayoutDirection): {
  positions: ReturnType<typeof computeLayout>;
  groupBoxes: ReturnType<typeof computeGroupBoxes>;
  rects: Map<string, Rect>;
} {
  const positions = computeLayout(flow, direction, { editable: true });
  const groupBoxes = computeGroupBoxes(flow, positions, { editable: true });
  const rects = new Map<string, Rect>();
  for (const node of flow.nodes) {
    const pos = positions.get(node.id)!;
    const size = getNodeSize(node, undefined, true);
    rects.set(node.id, { id: node.id, x: pos.x, y: pos.y, width: size.width, height: size.height });
  }
  return { positions, groupBoxes, rects };
}

test("SimpleNode defines primary main-out handle before all side-* handles", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "packages/web/src/components/SimpleNode.tsx"), "utf8");
  const mainInIdx = src.indexOf('id="main-in"');
  const mainOutIdx = src.indexOf('id="main-out"');
  const sideLeftOutIdx = src.indexOf('id="side-left-out"');
  assert.ok(mainInIdx > 0, "SimpleNode must declare id=\"main-in\"");
  assert.ok(mainOutIdx > 0, "SimpleNode must declare id=\"main-out\"");
  assert.ok(sideLeftOutIdx > 0, "SimpleNode must declare side-left-out");
  assert.ok(
    mainOutIdx < sideLeftOutIdx,
    "Primary source handle id=\"main-out\" must appear before side-left-out in DOM order"
  );
  assert.ok(
    src.includes("useUpdateNodeInternals"),
    "SimpleNode must invoke useUpdateNodeInternals when direction changes"
  );
});

test("all 10 presets bind forward edges to main-out/main-in, avoid node piercing on back-edges, and keep labels collision-free in TB & LR", () => {
  const presets = loadPresetFlows();

  for (const { file, flow } of presets) {
    for (const direction of ["TB", "LR"] as LayoutDirection[]) {
      const { positions, groupBoxes, rects } = buildNodeRects(flow, direction);
      const edges = buildCanvasEdges({
        flow,
        direction,
        positions,
        groupBoxes,
        editable: true,
        contextMode: "all",
        selectedEdgeId: null,
        conditionTitle: (expr) => expr,
        canvasPalette: TEST_PALETTE,
      });

      assert.equal(edges.length, flow.edges.length, `${file} (${direction}): expected all edges in contextMode=all`);

      const forwardEdges = edges.filter((e) => e.type === "forwardEdge");
      const backEdges = edges.filter((e) => e.type === "backEdge");
      assert.equal(
        forwardEdges.length + backEdges.length,
        edges.length,
        `${file} (${direction}): every edge must use forwardEdge or backEdge`
      );

      // 1. Every forward edge must explicitly bind main-out -> main-in
      for (const e of forwardEdges) {
        assert.equal(e.sourceHandle, "main-out", `${file} (${direction}) ${e.id}: sourceHandle`);
        assert.equal(e.targetHandle, "main-in", `${file} (${direction}) ${e.id}: targetHandle`);
      }

      // 2. Zero orthogonal back-edge segments may intersect any non-endpoint node box
      for (const e of backEdges) {
        const data = e.data as { points?: Point[] } | undefined;
        const pts = data?.points ?? [];
        assert.ok(pts.length >= 4, `${file} (${direction}) ${e.id}: expected >=4 orthogonal points`);
        const obstacles = [...rects.values()].filter((r) => r.id !== e.source && r.id !== e.target);
        for (let i = 0; i < pts.length - 1; i += 1) {
          for (const obs of obstacles) {
            const hits = segmentIntersectsRect(pts[i]!, pts[i + 1]!, obs, 0);
            assert.equal(
              hits,
              false,
              `${file} (${direction}) back-edge ${e.id} segment ${i} (${JSON.stringify(pts[i])}->${JSON.stringify(pts[i + 1])}) intersects node ${obs.id} (${JSON.stringify(obs)})`
            );
          }
        }
      }

      // 3. Zero label-rect overlaps across all labeled edges
      const labeled: Array<{ id: string; rect: BoxRect }> = [];
      for (const e of edges) {
        if (!e.label) continue;
        const rect = (e.data as { labelRect?: BoxRect } | undefined)?.labelRect;
        assert.ok(rect, `${file} (${direction}) ${e.id}: missing labelRect`);
        labeled.push({ id: e.id, rect });
      }
      for (let i = 0; i < labeled.length; i += 1) {
        for (let j = i + 1; j < labeled.length; j += 1) {
          const overlap = boxesOverlap(labeled[i]!.rect, labeled[j]!.rect, 0);
          assert.equal(
            overlap,
            false,
            `${file} (${direction}): label overlap between ${labeled[i]!.id} (${JSON.stringify(labeled[i]!.rect)}) and ${labeled[j]!.id} (${JSON.stringify(labeled[j]!.rect)})`
          );
        }
      }
    }
  }
});

test("check-fix-review-gate separates parallel forward edges, deflects synth~>revise around human_gate, and routes rev_arch back-edges clear of sibling reviewers", () => {
  const raw = fs.readFileSync(path.join(PRESETS_DIR, "check-fix-review-gate.sf"), "utf8");
  const flow = parseFlowScript(raw);
  const { positions, groupBoxes, rects } = buildNodeRects(flow, "TB");
  const edges = buildCanvasEdges({
    flow,
    direction: "TB",
    positions,
    groupBoxes,
    editable: true,
    contextMode: "all",
    selectedEdgeId: null,
    conditionTitle: (expr) => expr,
    canvasPalette: TEST_PALETTE,
  });

  const byId = new Map(edges.map((e) => [e.id, e]));

  // Parallel forward pairs have distinct non-zero lateral offsets and non-overlapping label rects
  for (const [ctrlId, ctxId] of [
    ["check_gate->fix", "check_gate~>fix"],
    ["human_gate->revise", "human_gate~>revise"],
  ] as const) {
    const ctrl = byId.get(ctrlId);
    const ctx = byId.get(ctxId);
    assert.ok(ctrl && ctx, `Missing parallel pair ${ctrlId} / ${ctxId}`);
    const ctrlData = ctrl.data as { lateralOffset?: number; labelRect?: BoxRect };
    const ctxData = ctx.data as { lateralOffset?: number; labelRect?: BoxRect };
    assert.notEqual(ctrlData.lateralOffset, ctxData.lateralOffset);
    assert.ok(ctrlData.labelRect && ctxData.labelRect);
    assert.equal(boxesOverlap(ctrlData.labelRect, ctxData.labelRect, 0), false);
  }

  // Skip-layer forward edge synth~>revise deflects around human_gate
  const skipEdge = byId.get("synth~>revise");
  assert.ok(skipEdge, "Missing synth~>revise");
  const skipData = skipEdge.data as { deflectCoord?: number };
  assert.ok(skipData.deflectCoord !== undefined, "synth~>revise must deflect laterally around human_gate");

  // Back-edges to rev_arch detour cleanly without piercing sibling review nodes
  const siblingRects = [rects.get("rev_contract")!, rects.get("rev_reliability")!];
  for (const backId of ["human_gate->rev_arch", "human_gate~>rev_arch"]) {
    const back = byId.get(backId);
    assert.ok(back, `Missing ${backId}`);
    assert.equal(back.targetHandle, "side-top-in", `${backId} should detour cleanly to side-top-in`);
    const pts = (back.data as { points: Point[] }).points;
    for (let i = 0; i < pts.length - 1; i += 1) {
      for (const obs of siblingRects) {
        assert.equal(segmentIntersectsRect(pts[i]!, pts[i + 1]!, obs, 0), false);
      }
    }
  }
});

test("spatial isBack and DFS layout classification are invariant to reversed node declaration order", () => {
  const raw = fs.readFileSync(path.join(PRESETS_DIR, "check-fix-review-gate.sf"), "utf8");
  const original = parseFlowScript(raw);
  const reversed: Flow = { ...original, nodes: [...original.nodes].reverse() };

  for (const direction of ["TB", "LR"] as LayoutDirection[]) {
    const origLayout = buildNodeRects(original, direction);
    const revLayout = buildNodeRects(reversed, direction);

    const origEdges = buildCanvasEdges({
      flow: original,
      direction,
      positions: origLayout.positions,
      groupBoxes: origLayout.groupBoxes,
      contextMode: "all",
      selectedEdgeId: null,
      conditionTitle: (expr) => expr,
      canvasPalette: TEST_PALETTE,
    });
    const revEdges = buildCanvasEdges({
      flow: reversed,
      direction,
      positions: revLayout.positions,
      groupBoxes: revLayout.groupBoxes,
      contextMode: "all",
      selectedEdgeId: null,
      conditionTitle: (expr) => expr,
      canvasPalette: TEST_PALETTE,
    });

    const origTypes = new Map(origEdges.map((e) => [e.id, e.type]));
    const revTypes = new Map(revEdges.map((e) => [e.id, e.type]));
    assert.deepEqual(revTypes, origTypes, `Edge forward/back classification must match under reversed declaration (${direction})`);
  }
});

test("dynamic node height estimation scales for multi-lens cards and respects measuredSizes overrides", () => {
  const raw = fs.readFileSync(path.join(PRESETS_DIR, "check-fix-review-gate.sf"), "utf8");
  const flow = parseFlowScript(raw);
  const gateNode = flow.nodes.find((n) => n.id === "human_gate")!;
  const checkNode = flow.nodes.find((n) => n.id === "check_gate")!;
  const multiLensNode = flow.nodes.find((n) => n.id === "rev_reliability")!;

  const gateH = estimateNodeHeight(gateNode, true);
  const checkH = estimateNodeHeight(checkNode, true);
  const lensH = estimateNodeHeight(multiLensNode, true);

  assert.ok(lensH > checkH, `3-lens node (${lensH}) should be taller than check node (${checkH})`);
  assert.ok(lensH > gateH + 80, `3-lens node (${lensH}) should be much taller than gate node (${gateH})`);

  const measured = new Map([[multiLensNode.id, { width: 280, height: 245 }]]);
  assert.deepEqual(getNodeSize(multiLensNode, measured, true), { width: 280, height: 245 });
});

test("contextMode focus / all / off filters and emphasizes context edges properly", () => {
  const raw = fs.readFileSync(path.join(PRESETS_DIR, "check-fix-review-gate.sf"), "utf8");
  const flow = parseFlowScript(raw);
  const { positions, groupBoxes } = buildNodeRects(flow, "TB");

  const offEdges = buildCanvasEdges({
    flow,
    direction: "TB",
    positions,
    groupBoxes,
    contextMode: "off",
    selectedEdgeId: null,
    conditionTitle: (expr) => expr,
    canvasPalette: TEST_PALETTE,
  });
  assert.equal(
    offEdges.filter((e) => (e.data as { isContext?: boolean }).isContext).length,
    0,
    "contextMode=off hides all context edges"
  );

  const focusUnselected = buildCanvasEdges({
    flow,
    direction: "TB",
    positions,
    groupBoxes,
    contextMode: "focus",
    selectedEdgeId: null,
    conditionTitle: (expr) => expr,
    canvasPalette: TEST_PALETTE,
  });
  const focusCtxUnselected = focusUnselected.filter((e) => (e.data as { isContext?: boolean }).isContext);
  assert.ok(focusCtxUnselected.length > 0, "contextMode=focus keeps subtle context paths visible");
  assert.ok(
    focusCtxUnselected.every((e) => !e.label && Number(e.style?.opacity) < 0.4),
    "unfocused context edges stay muted without persistent labels"
  );

  const focusHovered = buildCanvasEdges({
    flow,
    direction: "TB",
    positions,
    groupBoxes,
    contextMode: "focus",
    selectedEdgeId: null,
    hoveredNodeId: "synth",
    conditionTitle: (expr) => expr,
    canvasPalette: TEST_PALETTE,
  });
  const synthCtx = focusHovered.find((e) => e.id === "synth~>revise");
  assert.ok(synthCtx?.label && Number(synthCtx.style?.opacity) > 0.8, "hovering endpoint reveals context edge & label");
});

test("grouped flows fold group edges cleanly and avoid node piercing with measuredSizes overrides (F10)", () => {
  const grouped = parseFlowScript(`flow grouped-routing "Grouped Routing"
node impl agent "Implement"
group review_panel "Review Panel" {
  node rev_a agent readonly lenses=[abstraction-level-check] "Rev A"
  node rev_b agent readonly lenses=[long-term-health] "Rev B"
}
node synth synthesize from=review_panel
node gate1 gate review=synth actions=[approve, re_review, abort] "Decide"

impl -> review_panel
review_panel -> synth -> gate1
gate1 -> review_panel when="steps.gate1.action == 're_review'" max=2 label="Re-review"
gate1 ~> [review_panel, synth] label="Prior Gate"
impl ~> rev_a label="Extra Context"
`);

  const measuredSizes = new Map([
    ["rev_a", { width: 290, height: 220 }],
    ["rev_b", { width: 290, height: 240 }],
    ["synth", { width: 280, height: 150 }],
  ]);

  for (const direction of ["TB", "LR"] as LayoutDirection[]) {
    const positions = computeLayout(grouped, direction, { editable: true, measuredSizes });
    const groupBoxes = computeGroupBoxes(grouped, positions, { editable: true, measuredSizes });
    assert.equal(groupBoxes.length, 1, `Expected 1 group box (${direction})`);
    const edges = buildCanvasEdges({
      flow: grouped,
      direction,
      positions,
      groupBoxes,
      measuredSizes,
      editable: true,
      contextMode: "all",
      selectedEdgeId: null,
      conditionTitle: (expr) => expr,
      canvasPalette: TEST_PALETTE,
    });

    // Group folding collapses member edges into group canvas node endpoints while keeping member-specific edge
    assert.ok(edges.length < grouped.edges.length, `Expected folded group edges (${direction})`);
    assert.ok(edges.some((e) => e.source === "impl" && e.target === "rev_a"), "member-specific edge preserved");
    assert.ok(edges.some((e) => e.type === "backEdge"), `Expected back-edge for re_review (${direction})`);

    const nodeRects = new Map<string, Rect>();
    for (const n of grouped.nodes) {
      const p = positions.get(n.id)!;
      const s = getNodeSize(n, measuredSizes, true);
      nodeRects.set(n.id, { id: n.id, x: p.x, y: p.y, width: s.width, height: s.height });
    }
    for (const e of edges.filter((edge) => edge.type === "backEdge")) {
      const pts = (e.data as { points?: Point[] } | undefined)?.points ?? [];
      assert.ok(pts.length >= 4);
      const obstacles = [...nodeRects.values()].filter((r) => r.id !== e.source && r.id !== e.target);
      for (let i = 0; i < pts.length - 1; i += 1) {
        for (const obs of obstacles) {
          assert.equal(
            segmentIntersectsRect(pts[i]!, pts[i + 1]!, obs, 0),
            false,
            `grouped ${direction} back-edge ${e.id} must not pierce ${obs.id}`
          );
        }
      }
    }
  }
});

test("detectLayoutBackEdges is invariant to declaration order even for entry-less cycles (F13)", () => {
  const twoCycleA = detectLayoutBackEdges(["a", "b"], [
    { from: "a", to: "b" },
    { from: "b", to: "a" },
  ]);
  const twoCycleB = detectLayoutBackEdges(["b", "a"], [
    { from: "b", to: "a" },
    { from: "a", to: "b" },
  ]);
  assert.deepEqual([...twoCycleA].sort(), [...twoCycleB].sort());
  assert.deepEqual([...twoCycleA], ["b->a"]);

  const fourEdges = [
    { from: "a", to: "b" },
    { from: "b", to: "c" },
    { from: "c", to: "a" },
    { from: "c", to: "d" },
    { from: "d", to: "a" },
  ];
  const fourA = detectLayoutBackEdges(["a", "b", "c", "d"], fourEdges);
  const fourB = detectLayoutBackEdges(["d", "c", "b", "a"], [...fourEdges].reverse());
  assert.deepEqual([...fourA].sort(), [...fourB].sort());
});
