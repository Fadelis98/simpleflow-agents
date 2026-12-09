import { MarkerType, type Edge } from "@xyflow/react";
import type { Flow, FlowEdge, FlowGroup, FlowNodePosition, RunState } from "@simpleflow/core/contracts";
import {
  groupCanvasNodeId,
  isSpatialBackEdge,
  routeBackEdges,
  routeForwardEdges,
  type BackEdgeRouteInput,
  type BoxRect,
  type ForwardEdgeRouteInput,
  type Rect,
} from "./edgeRouting.js";
import {
  getNodeSize,
  getValidFlowGroups,
  type GroupBox,
  type LayoutDirection,
  type NodeSize,
} from "./graphLayout.js";

export type ContextEdgeMode = "focus" | "all" | "off";

export interface CanvasEdgePalette {
  edgeSelected: string;
  edgeFired: string;
  edgeBack: string;
  edgeDefault: string;
  labelTextSelected: string;
  labelText: string;
  labelBg: string;
}

interface VisualEdgeSpec {
  id: string;
  source: string;
  target: string;
  kind: "control" | "context";
  when?: string;
  max?: number;
  label?: string;
  underlyingEdgeIds: string[];
}

function edgeAttrSig(edge: Pick<FlowEdge, "kind" | "when" | "max" | "label">): string {
  return JSON.stringify([edge.kind ?? "control", edge.when ?? "", edge.max ?? null, edge.label ?? ""]);
}

function foldVisualEdges(flow: Flow, groups: FlowGroup[]): VisualEdgeSpec[] {
  const initial: VisualEdgeSpec[] = flow.edges.map((e) => ({
    id: e.id,
    source: e.from,
    target: e.to,
    kind: e.kind ?? "control",
    ...(e.when !== undefined ? { when: e.when } : {}),
    ...(e.max !== undefined ? { max: e.max } : {}),
    ...(e.label !== undefined ? { label: e.label } : {}),
    underlyingEdgeIds: [e.id],
  }));

  if (groups.length === 0) return initial;

  const outBuckets = new Map<string, VisualEdgeSpec[]>();
  const outOrder: string[] = [];
  for (const e of initial) {
    const key = `${e.source}\0${edgeAttrSig(e)}`;
    const list = outBuckets.get(key);
    if (list) list.push(e);
    else {
      outBuckets.set(key, [e]);
      outOrder.push(key);
    }
  }

  const afterTargetFold: VisualEdgeSpec[] = [];
  for (const key of outOrder) {
    const bucket = outBuckets.get(key)!;
    const consumed = new Set<number>();

    for (const grp of groups) {
      if (grp.nodeIds.length < 2) continue;
      const memberIndices = grp.nodeIds.map((nid) =>
        bucket.findIndex((item, idx) => !consumed.has(idx) && item.target === nid)
      );
      if (memberIndices.every((idx) => idx >= 0)) {
        const matched = memberIndices.map((idx) => bucket[idx]!);
        for (const idx of memberIndices) consumed.add(idx);
        const sample = matched[0]!;
        const underlying = matched.flatMap((m) => m.underlyingEdgeIds);
        afterTargetFold.push({
          ...sample,
          id: `grp-edge:${sample.source}->${grp.id}:${underlying[0]}`,
          target: groupCanvasNodeId(grp.id),
          underlyingEdgeIds: underlying,
        });
      }
    }

    bucket.forEach((item, idx) => {
      if (!consumed.has(idx)) afterTargetFold.push(item);
    });
  }

  const inBuckets = new Map<string, VisualEdgeSpec[]>();
  const inOrder: string[] = [];
  for (const e of afterTargetFold) {
    const key = `${e.target}\0${edgeAttrSig(e)}`;
    const list = inBuckets.get(key);
    if (list) list.push(e);
    else {
      inBuckets.set(key, [e]);
      inOrder.push(key);
    }
  }

  const afterSourceFold: VisualEdgeSpec[] = [];
  for (const key of inOrder) {
    const bucket = inBuckets.get(key)!;
    const consumed = new Set<number>();

    for (const grp of groups) {
      if (grp.nodeIds.length < 2) continue;
      const memberIndices = grp.nodeIds.map((nid) =>
        bucket.findIndex((item, idx) => !consumed.has(idx) && item.source === nid)
      );
      if (memberIndices.every((idx) => idx >= 0)) {
        const matched = memberIndices.map((idx) => bucket[idx]!);
        for (const idx of memberIndices) consumed.add(idx);
        const sample = matched[0]!;
        const underlying = matched.flatMap((m) => m.underlyingEdgeIds);
        afterSourceFold.push({
          ...sample,
          id: `grp-edge:${grp.id}->${sample.target}:${underlying[0]}`,
          source: groupCanvasNodeId(grp.id),
          underlyingEdgeIds: underlying,
        });
      }
    }

    bucket.forEach((item, idx) => {
      if (!consumed.has(idx)) afterSourceFold.push(item);
    });
  }

  return afterSourceFold;
}

export function buildCanvasEdges(params: {
  flow: Flow;
  direction: LayoutDirection;
  positions: Map<string, FlowNodePosition>;
  groupBoxes: GroupBox[];
  measuredSizes?: Map<string, NodeSize>;
  editable?: boolean;
  contextMode?: ContextEdgeMode;
  runState?: RunState | null;
  selectedNodeId?: string | null;
  selectedEdgeId: string | null;
  hoveredNodeId?: string | null;
  hoveredEdgeId?: string | null;
  conditionTitle: (expr: string) => string;
  canvasPalette: CanvasEdgePalette;
}): Edge[] {
  const {
    flow,
    direction,
    positions,
    groupBoxes,
    measuredSizes,
    editable = true,
    contextMode = "all",
    runState,
    selectedNodeId = null,
    selectedEdgeId,
    hoveredNodeId = null,
    hoveredEdgeId = null,
    conditionTitle,
    canvasPalette,
  } = params;

  const validGroups = getValidFlowGroups(flow);
  const visualSpecs = foldVisualEdges(flow, validGroups);

  const nodeRects = new Map<string, Rect>();
  const allObstacles: Rect[] = [];
  const groupMembersByCanvasId = new Map<string, Set<string>>();

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of flow.nodes) {
    const pos = positions.get(n.id) ?? { x: 40, y: 40 };
    const size = getNodeSize(n, measuredSizes, editable);
    const rect: Rect = { id: n.id, x: pos.x, y: pos.y, width: size.width, height: size.height };
    nodeRects.set(n.id, rect);
    allObstacles.push(rect);
    minX = Math.min(minX, rect.x);
    maxX = Math.max(maxX, rect.x + rect.width);
    minY = Math.min(minY, rect.y);
    maxY = Math.max(maxY, rect.y + rect.height);
  }

  for (const box of groupBoxes) {
    const cid = groupCanvasNodeId(box.group.id);
    const rect: Rect = { id: cid, x: box.x, y: box.y, width: box.width, height: box.height };
    nodeRects.set(cid, rect);
    groupMembersByCanvasId.set(cid, new Set(box.group.nodeIds));
    minX = Math.min(minX, box.x);
    maxX = Math.max(maxX, box.x + box.width);
    minY = Math.min(minY, box.y);
    maxY = Math.max(maxY, box.y + box.height);
  }

  const bounds = {
    minX: Number.isFinite(minX) ? minX : 0,
    maxX: Number.isFinite(maxX) ? maxX : 300,
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 200,
  };

  const isEndpointFocused = (canvasId: string): boolean => {
    if (selectedNodeId && (selectedNodeId === canvasId || groupMembersByCanvasId.get(canvasId)?.has(selectedNodeId))) {
      return true;
    }
    if (hoveredNodeId && (hoveredNodeId === canvasId || groupMembersByCanvasId.get(canvasId)?.has(hoveredNodeId))) {
      return true;
    }
    return false;
  };

  interface PreparedSpec {
    spec: VisualEdgeSpec;
    isContext: boolean;
    isSelected: boolean;
    isFocusedContext: boolean;
    isBack: boolean;
    fired: boolean;
    fullLabel?: string;
    displayLabel?: string;
    strokeColor: string;
    opacity: number;
    strokeWidth: number;
  }

  const prepared: PreparedSpec[] = [];
  const backInputs: BackEdgeRouteInput[] = [];
  const forwardInputs: ForwardEdgeRouteInput[] = [];

  for (const spec of visualSpecs) {
    const isContext = spec.kind === "context";
    const isSelected =
      selectedEdgeId !== null &&
      (selectedEdgeId === spec.id || spec.underlyingEdgeIds.includes(selectedEdgeId));

    if (isContext && contextMode === "off" && !isSelected) continue;

    const fireCounts = isContext
      ? [0]
      : spec.underlyingEdgeIds.map((eid) => runState?.cursor?.edgeFireCounts?.[eid] ?? 0);
    const maxFireCount = Math.max(...fireCounts, 0);
    const fired = maxFireCount > 0;

    const srcRect = nodeRects.get(spec.source);
    const tgtRect = nodeRects.get(spec.target);
    const isBack =
      srcRect && tgtRect ? isSpatialBackEdge(srcRect, tgtRect, direction) : spec.source === spec.target;

    const isFocusedContext =
      isContext &&
      (contextMode === "all" ||
        isSelected ||
        hoveredEdgeId === spec.id ||
        isEndpointFocused(spec.source) ||
        isEndpointFocused(spec.target));

    const parts: string[] = [];
    if (isContext) parts.push("context");
    if (spec.label) parts.push(spec.label);
    else if (!isContext && spec.when) parts.push(conditionTitle(spec.when));
    if (!isContext && spec.max !== undefined) parts.push(`≤${spec.max}`);
    if (fired) parts.push(`(${maxFireCount})`);
    const fullLabel = parts.join(" · ") || undefined;
    const displayLabel = isContext && !isFocusedContext ? undefined : fullLabel;

    const strokeColor = isSelected
      ? canvasPalette.edgeSelected
      : isContext
        ? "#0891b2"
        : fired
          ? canvasPalette.edgeFired
          : isBack
            ? canvasPalette.edgeBack
            : canvasPalette.edgeDefault;

    const mutedContext = isContext && !isFocusedContext;
    const opacity = mutedContext ? 0.22 : isContext && !isSelected ? 0.88 : 1;
    const strokeWidth = isSelected || fired ? 2.2 : isContext && isFocusedContext && contextMode === "focus" ? 2 : mutedContext ? 1.2 : 1.5;

    prepared.push({
      spec,
      isContext,
      isSelected,
      isFocusedContext,
      isBack,
      fired,
      fullLabel,
      displayLabel,
      strokeColor,
      opacity,
      strokeWidth,
    });

    if (isBack) {
      backInputs.push({
        id: spec.id,
        source: spec.source,
        target: spec.target,
        label: displayLabel,
        isContext,
      });
    } else {
      forwardInputs.push({
        id: spec.id,
        source: spec.source,
        target: spec.target,
        label: displayLabel,
        isContext,
      });
    }
  }

  const placedLabels: BoxRect[] = [];
  const backPlans = routeBackEdges({
    specs: backInputs,
    direction,
    nodeRects,
    allObstacles,
    bounds,
    placedLabels,
    groupMembersByCanvasId,
  });
  const forwardPlans = routeForwardEdges({
    specs: forwardInputs,
    direction,
    nodeRects,
    allObstacles,
    placedLabels,
    groupMembersByCanvasId,
  });

  return prepared.map((item) => {
    const { spec, isContext, isSelected, isFocusedContext, isBack, fired, displayLabel, strokeColor, opacity, strokeWidth } = item;
    const labelTextColor = isSelected ? canvasPalette.labelTextSelected : canvasPalette.labelText;
    const baseEdge: Edge = {
      id: spec.id,
      source: spec.source,
      target: spec.target,
      selected: isSelected,
      animated: fired && runState?.status === "RUNNING",
      zIndex: isSelected || hoveredEdgeId === spec.id ? 4 : 0,
      label: displayLabel,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: strokeColor,
        width: 17,
        height: 17,
      },
      style: {
        stroke: strokeColor,
        strokeWidth,
        strokeDasharray: isContext ? "6 4" : isBack ? "5 4" : undefined,
        opacity,
      },
    };

    if (isBack) {
      const plan = backPlans.get(spec.id);
      return {
        ...baseEdge,
        type: "backEdge",
        sourceHandle: plan?.sourceHandle ?? (direction === "TB" ? "side-left-out" : "side-top-out"),
        targetHandle: plan?.targetHandle ?? (direction === "TB" ? "side-left-in" : "side-top-in"),
        data: {
          underlyingEdgeIds: spec.underlyingEdgeIds,
          orientation: plan?.orientation ?? (direction === "TB" ? "vertical" : "horizontal"),
          railCoord: plan?.railCoord ?? (direction === "TB" ? bounds.minX - 44 : bounds.minY - 40),
          exitGutterCoord: plan?.exitGutterCoord,
          entryGutterCoord: plan?.entryGutterCoord,
          labelX: plan?.labelPoint?.x,
          labelY: plan?.labelPoint?.y,
          labelRect: plan?.labelRect,
          points: plan?.points,
          labelTextColor,
          labelBgColor: canvasPalette.labelBg,
          isContext,
        },
      };
    }

    const plan = forwardPlans.get(spec.id);
    return {
      ...baseEdge,
      type: "forwardEdge",
      sourceHandle: "main-out",
      targetHandle: "main-in",
      data: {
        underlyingEdgeIds: spec.underlyingEdgeIds,
        direction,
        lateralOffset: plan?.lateralOffset ?? 0,
        deflectCoord: plan?.deflectCoord,
        labelT: plan?.labelT ?? 0.5,
        labelX: plan?.labelPoint?.x,
        labelY: plan?.labelPoint?.y,
        labelRect: plan?.labelRect,
        labelTextColor,
        labelBgColor: canvasPalette.labelBg,
        isContext,
      },
    };
  });
}
