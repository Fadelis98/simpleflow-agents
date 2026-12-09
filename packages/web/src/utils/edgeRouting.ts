import {
  buildBackEdgePoints,
  computeForwardBezier,
  evalCubicBezier,
  pointInRect,
  segmentIntersectsRect,
  type BackEdgeSide,
  type BoxRect,
  type CubicBezierSpec,
  type Point,
  type Rect,
  type RoutingDirection,
} from "./edgeGeometry.js";
import { placeForwardLabel, placeRailLabel } from "./edgeLabelPlacement.js";

export * from "./edgeGeometry.js";

export interface BackEdgeRouteInput {
  id: string;
  source: string;
  target: string;
  label?: string;
  isContext: boolean;
}

export interface BackEdgeRoutePlan {
  id: string;
  side: BackEdgeSide;
  orientation: "vertical" | "horizontal";
  sourceHandle: string;
  targetHandle: string;
  railCoord: number;
  exitGutterCoord?: number;
  entryGutterCoord?: number;
  points: Point[];
  labelPoint?: Point;
  labelRect?: BoxRect;
}

export interface ForwardEdgeRouteInput {
  id: string;
  source: string;
  target: string;
  label?: string;
  isContext: boolean;
}

export interface ForwardEdgeRoutePlan {
  id: string;
  sourceHandle: "main-out";
  targetHandle: "main-in";
  parallelIndex: number;
  parallelCount: number;
  lateralOffset: number;
  deflectCoord?: number;
  labelT: number;
  labelPoint?: Point;
  labelRect?: BoxRect;
}

function allocateIntervalLane(lanes: Array<Array<[number, number]>>, spanA: number, spanB: number): number {
  const lo = Math.min(spanA, spanB) - 18;
  const hi = Math.max(spanA, spanB) + 18;
  for (let i = 0; i < lanes.length; i += 1) {
    if (!lanes[i]!.some(([a, b]) => lo < b && hi > a)) {
      lanes[i]!.push([lo, hi]);
      return i;
    }
  }
  lanes.push([[lo, hi]]);
  return lanes.length - 1;
}

function findClearGutter(params: {
  axis: "horizontal" | "vertical";
  anchorCoord: number;
  stepDir: -1 | 1;
  spanA: number;
  spanB: number;
  obstacles: Rect[];
  usedCoords: number[];
  maxOffset?: number;
}): number {
  const { axis, anchorCoord, stepDir, spanA, spanB, obstacles, usedCoords, maxOffset = 220 } = params;
  const isClear = (coord: number): boolean => {
    const segA = axis === "horizontal" ? { x: spanA, y: coord } : { x: coord, y: spanA };
    const segB = axis === "horizontal" ? { x: spanB, y: coord } : { x: coord, y: spanB };
    const stubA = axis === "horizontal" ? { x: spanB, y: coord } : { x: coord, y: spanB };
    const stubB = axis === "horizontal" ? { x: spanB, y: anchorCoord } : { x: anchorCoord, y: spanB };
    return obstacles.every(
      (obs) => !segmentIntersectsRect(segA, segB, obs, 14) && !segmentIntersectsRect(stubA, stubB, obs, 6)
    );
  };

  let firstClear: number | undefined;
  for (let offset = 24; offset <= maxOffset; offset += 14) {
    const candidate = anchorCoord + stepDir * offset;
    if (!isClear(candidate)) continue;
    if (firstClear === undefined) firstClear = candidate;
    if (!usedCoords.some((u) => Math.abs(u - candidate) < 12)) {
      usedCoords.push(candidate);
      return candidate;
    }
  }
  const chosen = firstClear ?? anchorCoord + stepDir * 28;
  usedCoords.push(chosen);
  return chosen;
}

function resolveBackEndPort(params: {
  role: "source" | "target";
  rect: Rect;
  direction: RoutingDirection;
  side: BackEdgeSide;
  probeRail: number;
  obstacles: Rect[];
  usedGutterCoords: number[];
}): { handle: string; pt: Point; gutterCoord?: number } {
  const { role, rect, direction, side, probeRail, obstacles, usedGutterCoords } = params;
  const suffix = role === "source" ? "out" : "in";
  const isSource = role === "source";

  if (direction === "TB") {
    const directPt = { x: side === "left" ? rect.x : rect.x + rect.width, y: rect.y + rect.height / 2 };
    const railPt = { x: probeRail, y: directPt.y };
    const blocked = obstacles.some((o) =>
      isSource ? segmentIntersectsRect(directPt, railPt, o, 5) : segmentIntersectsRect(railPt, directPt, o, 5)
    );
    if (!blocked) return { handle: `side-${side}-${suffix}`, pt: directPt };

    const pt = { x: rect.x + rect.width / 2, y: isSource ? rect.y + rect.height : rect.y };
    const gutterCoord = findClearGutter({
      axis: "horizontal",
      anchorCoord: pt.y,
      stepDir: isSource ? 1 : -1,
      spanA: probeRail,
      spanB: pt.x,
      obstacles,
      usedCoords: usedGutterCoords,
    });
    return { handle: isSource ? "side-bottom-out" : "side-top-in", pt, gutterCoord };
  }

  const directPt = { x: rect.x + rect.width / 2, y: side === "top" ? rect.y : rect.y + rect.height };
  const railPt = { x: directPt.x, y: probeRail };
  const blocked = obstacles.some((o) =>
    isSource ? segmentIntersectsRect(directPt, railPt, o, 5) : segmentIntersectsRect(railPt, directPt, o, 5)
  );
  if (!blocked) return { handle: `side-${side}-${suffix}`, pt: directPt };

  const pt = { x: isSource ? rect.x + rect.width : rect.x, y: rect.y + rect.height / 2 };
  const gutterCoord = findClearGutter({
    axis: "vertical",
    anchorCoord: pt.x,
    stepDir: isSource ? 1 : -1,
    spanA: probeRail,
    spanB: pt.y,
    obstacles,
    usedCoords: usedGutterCoords,
  });
  return { handle: isSource ? "side-right-out" : "side-left-in", pt, gutterCoord };
}

export function routeBackEdges(params: {
  specs: BackEdgeRouteInput[];
  direction: RoutingDirection;
  nodeRects: Map<string, Rect>;
  allObstacles: Rect[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  placedLabels: BoxRect[];
  groupMembersByCanvasId?: Map<string, Set<string>>;
}): Map<string, BackEdgeRoutePlan> {
  const { specs, direction, nodeRects, allObstacles, bounds, placedLabels, groupMembersByCanvasId } = params;
  const result = new Map<string, BackEdgeRoutePlan>();
  if (specs.length === 0) return result;

  const lanesBySide: Record<BackEdgeSide, Array<Array<[number, number]>>> = {
    left: [],
    right: [],
    top: [],
    bottom: [],
  };
  const sideCounts: Record<BackEdgeSide, number> = { left: 0, right: 0, top: 0, bottom: 0 };
  const usedGutterCoords: number[] = [];

  const ordered = [...specs].sort((a, b) => {
    const sa = nodeRects.get(a.source);
    const ta = nodeRects.get(a.target);
    const sb = nodeRects.get(b.source);
    const tb = nodeRects.get(b.target);
    const spanA = sa && ta ? (direction === "TB" ? Math.abs(sa.y - ta.y) : Math.abs(sa.x - ta.x)) : 0;
    const spanB = sb && tb ? (direction === "TB" ? Math.abs(sb.y - tb.y) : Math.abs(sb.x - tb.x)) : 0;
    if (spanA !== spanB) return spanA - spanB;
    return Number(a.isContext) - Number(b.isContext);
  });

  const [sideA, sideB]: [BackEdgeSide, BackEdgeSide] = direction === "TB" ? ["left", "right"] : ["top", "bottom"];

  for (const spec of ordered) {
    const src = nodeRects.get(spec.source);
    const tgt = nodeRects.get(spec.target);
    if (!src || !tgt) continue;

    const srcMembers = groupMembersByCanvasId?.get(spec.source);
    const tgtMembers = groupMembersByCanvasId?.get(spec.target);
    const obstacles = allObstacles.filter(
      (r) => r.id !== spec.source && r.id !== spec.target && !srcMembers?.has(r.id) && !tgtMembers?.has(r.id)
    );
    const orientation = direction === "TB" ? "vertical" : "horizontal";

    const probeFor = (side: BackEdgeSide): number =>
      side === "left"
        ? bounds.minX - 44
        : side === "right"
          ? bounds.maxX + 44
          : side === "top"
            ? bounds.minY - 40
            : bounds.maxY + 40;

    const scoreSide = (side: BackEdgeSide): number => {
      const probeRail = probeFor(side);
      let obsHits = 0;
      let dist = 0;
      if (direction === "TB") {
        const srcX = side === "left" ? src.x : src.x + src.width;
        const srcY = src.y + src.height / 2;
        const tgtX = side === "left" ? tgt.x : tgt.x + tgt.width;
        const tgtY = tgt.y + tgt.height / 2;
        dist = (Math.abs(srcX - probeRail) + Math.abs(tgtX - probeRail)) / 2;
        for (const o of obstacles) {
          if (segmentIntersectsRect({ x: srcX, y: srcY }, { x: probeRail, y: srcY }, o, 5)) obsHits += 1;
          if (segmentIntersectsRect({ x: probeRail, y: tgtY }, { x: tgtX, y: tgtY }, o, 5)) obsHits += 1;
        }
      } else {
        const srcX = src.x + src.width / 2;
        const srcY = side === "top" ? src.y : src.y + src.height;
        const tgtX = tgt.x + tgt.width / 2;
        const tgtY = side === "top" ? tgt.y : tgt.y + tgt.height;
        dist = (Math.abs(srcY - probeRail) + Math.abs(tgtY - probeRail)) / 2;
        for (const o of obstacles) {
          if (segmentIntersectsRect({ x: srcX, y: srcY }, { x: srcX, y: probeRail }, o, 5)) obsHits += 1;
          if (segmentIntersectsRect({ x: tgtX, y: probeRail }, { x: tgtX, y: tgtY }, o, 5)) obsHits += 1;
        }
      }
      return obsHits * 260 + dist * 0.45 + sideCounts[side] * 135;
    };

    const side = scoreSide(sideA) <= scoreSide(sideB) ? sideA : sideB;
    sideCounts[side] += 1;

    const probeRail = probeFor(side);
    const srcPort = resolveBackEndPort({
      role: "source",
      rect: src,
      direction,
      side,
      probeRail,
      obstacles,
      usedGutterCoords,
    });
    const tgtPort = resolveBackEndPort({
      role: "target",
      rect: tgt,
      direction,
      side,
      probeRail,
      obstacles,
      usedGutterCoords,
    });

    const railStart =
      orientation === "vertical" ? (srcPort.gutterCoord ?? srcPort.pt.y) : (srcPort.gutterCoord ?? srcPort.pt.x);
    const railEnd =
      orientation === "vertical" ? (tgtPort.gutterCoord ?? tgtPort.pt.y) : (tgtPort.gutterCoord ?? tgtPort.pt.x);
    const laneIdx = allocateIntervalLane(lanesBySide[side], railStart, railEnd);
    const railCoord =
      side === "left"
        ? bounds.minX - 44 - laneIdx * 30
        : side === "right"
          ? bounds.maxX + 44 + laneIdx * 30
          : side === "top"
            ? bounds.minY - 40 - laneIdx * 30
            : bounds.maxY + 40 + laneIdx * 30;

    const points = buildBackEdgePoints({
      sourceX: srcPort.pt.x,
      sourceY: srcPort.pt.y,
      targetX: tgtPort.pt.x,
      targetY: tgtPort.pt.y,
      railCoord,
      orientation,
      exitGutterCoord: srcPort.gutterCoord,
      entryGutterCoord: tgtPort.gutterCoord,
    });

    let labelPoint: Point | undefined;
    let labelRect: BoxRect | undefined;
    if (spec.label) {
      const placed = placeRailLabel({
        label: spec.label,
        orientation,
        side,
        railCoord,
        railStart,
        railEnd,
        placedLabels,
        allNodes: allObstacles,
      });
      labelPoint = placed.point;
      labelRect = placed.rect;
    }

    result.set(spec.id, {
      id: spec.id,
      side,
      orientation,
      sourceHandle: srcPort.handle,
      targetHandle: tgtPort.handle,
      railCoord,
      exitGutterCoord: srcPort.gutterCoord,
      entryGutterCoord: tgtPort.gutterCoord,
      points,
      labelPoint,
      labelRect,
    });
  }

  return result;
}

export function routeForwardEdges(params: {
  specs: ForwardEdgeRouteInput[];
  direction: RoutingDirection;
  nodeRects: Map<string, Rect>;
  allObstacles: Rect[];
  placedLabels: BoxRect[];
  groupMembersByCanvasId?: Map<string, Set<string>>;
}): Map<string, ForwardEdgeRoutePlan> {
  const { specs, direction, nodeRects, allObstacles, placedLabels, groupMembersByCanvasId } = params;
  const result = new Map<string, ForwardEdgeRoutePlan>();
  if (specs.length === 0) return result;

  const groups = new Map<string, ForwardEdgeRouteInput[]>();
  for (const spec of specs) {
    const key = `${spec.source}->${spec.target}`;
    const list = groups.get(key);
    if (list) list.push(spec);
    else groups.set(key, [spec]);
  }

  const curveHitsObstacle = (bezier: CubicBezierSpec, obstacles: Rect[]): Rect[] => {
    const hitSet = new Set<Rect>();
    for (let i = 1; i <= 15; i += 1) {
      const pt = evalCubicBezier(bezier, i / 16);
      for (const obs of obstacles) {
        if (pointInRect(pt, obs, 10)) hitSet.add(obs);
      }
    }
    return [...hitSet];
  };

  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => Number(a.isContext) - Number(b.isContext));
    const count = ordered.length;

    ordered.forEach((spec, idx) => {
      const src = nodeRects.get(spec.source);
      const tgt = nodeRects.get(spec.target);
      if (!src || !tgt) {
        result.set(spec.id, {
          id: spec.id,
          sourceHandle: "main-out",
          targetHandle: "main-in",
          parallelIndex: idx,
          parallelCount: count,
          lateralOffset: 0,
          labelT: 0.5,
        });
        return;
      }

      const srcPt =
        direction === "TB"
          ? { x: src.x + src.width / 2, y: src.y + src.height }
          : { x: src.x + src.width, y: src.y + src.height / 2 };
      const tgtPt =
        direction === "TB"
          ? { x: tgt.x + tgt.width / 2, y: tgt.y }
          : { x: tgt.x, y: tgt.y + tgt.height / 2 };

      const centered = count > 1 ? idx - (count - 1) / 2 : 0;
      const lateralOffset = count > 1 ? centered * 68 : 0;
      const preferredT =
        count === 1 ? 0.5 : count === 2 ? (idx === 0 ? 0.3 : 0.7) : 0.24 + (idx / (count - 1)) * 0.52;

      const srcMembers = groupMembersByCanvasId?.get(spec.source);
    const tgtMembers = groupMembersByCanvasId?.get(spec.target);
    const obstacles = allObstacles.filter(
      (r) => r.id !== spec.source && r.id !== spec.target && !srcMembers?.has(r.id) && !tgtMembers?.has(r.id)
    );
      let bezier = computeForwardBezier({
        sourceX: srcPt.x,
        sourceY: srcPt.y,
        targetX: tgtPt.x,
        targetY: tgtPt.y,
        direction,
        lateralOffset,
      });

      let deflectCoord: number | undefined;
      const initialHits = curveHitsObstacle(bezier, obstacles);
      if (initialHits.length > 0) {
        const tryDeflect = (dirSign: 1 | -1): { coord: number; dist: number; bez: CubicBezierSpec } | null => {
          const anchor =
            direction === "TB"
              ? dirSign > 0
                ? Math.max(...initialHits.map((r) => r.x + r.width))
                : Math.min(...initialHits.map((r) => r.x))
              : dirSign > 0
                ? Math.max(...initialHits.map((r) => r.y + r.height))
                : Math.min(...initialHits.map((r) => r.y));
          const midRef = direction === "TB" ? (srcPt.x + tgtPt.x) / 2 : (srcPt.y + tgtPt.y) / 2;

          for (let pad = 44; pad <= 420; pad += 28) {
            const targetEdge = anchor + dirSign * pad;
            const coord = midRef + (targetEdge - midRef) / 0.75 + (count > 1 ? centered * 32 : 0);
            const candidate = computeForwardBezier({
              sourceX: srcPt.x,
              sourceY: srcPt.y,
              targetX: tgtPt.x,
              targetY: tgtPt.y,
              direction,
              deflectCoord: coord,
            });
            if (curveHitsObstacle(candidate, obstacles).length === 0) {
              return { coord: Math.round(coord), dist: Math.abs(coord - midRef), bez: candidate };
            }
          }
          return null;
        };

        const posCand = tryDeflect(1);
        const negCand = tryDeflect(-1);
        const chosen =
          posCand && negCand
            ? posCand.dist <= negCand.dist + 24
              ? posCand
              : negCand
            : posCand ?? negCand;
        if (chosen) {
          deflectCoord = chosen.coord;
          bezier = chosen.bez;
        }
      }

      let labelT = preferredT;
      let labelPoint: Point | undefined;
      let labelRect: BoxRect | undefined;
      if (spec.label) {
        const placed = placeForwardLabel({
          label: spec.label,
          bezier,
          preferredT,
          direction,
          placedLabels,
          allNodes: allObstacles,
        });
        labelT = placed.labelT;
        labelPoint = placed.point;
        labelRect = placed.rect;
      }

      result.set(spec.id, {
        id: spec.id,
        sourceHandle: "main-out",
        targetHandle: "main-in",
        parallelIndex: idx,
        parallelCount: count,
        lateralOffset,
        deflectCoord,
        labelT,
        labelPoint,
        labelRect,
      });
    });
  }

  return result;
}
