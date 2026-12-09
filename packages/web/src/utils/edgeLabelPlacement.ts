import {
  boxesOverlap,
  estimateLabelSize,
  evalCubicBezier,
  makeCenteredBox,
  type BackEdgeSide,
  type BoxRect,
  type CubicBezierSpec,
  type Point,
  type Rect,
  type RoutingDirection,
} from "./edgeGeometry.js";

export function placeRailLabel(params: {
  label: string;
  orientation: "vertical" | "horizontal";
  side: BackEdgeSide;
  railCoord: number;
  railStart: number;
  railEnd: number;
  placedLabels: BoxRect[];
  allNodes: Rect[];
}): { point: Point; rect: BoxRect } {
  const { label, orientation, side, railCoord, railStart, railEnd, placedLabels, allNodes } = params;
  const size = estimateLabelSize(label);
  const lo = Math.min(railStart, railEnd);
  const hi = Math.max(railStart, railEnd);
  const span = Math.max(1, hi - lo);
  const margin = Math.min(24, span * 0.14);

  const fractions = [0.5, 0.35, 0.65, 0.24, 0.76, 0.16, 0.84, 0.42, 0.58, 0.29, 0.71, 0.1, 0.9];
  const axisCoords = fractions.map((f) => lo + margin + f * Math.max(0, span - 2 * margin));
  for (let c = lo + margin; c <= hi - margin; c += 28) axisCoords.push(c);

  const outwardSign = side === "left" || side === "top" ? -1 : 1;
  const perpShifts =
    orientation === "vertical"
      ? [0, outwardSign * 36, outwardSign * 80, outwardSign * 128]
      : [0, outwardSign * 28, outwardSign * 58, outwardSign * 90];

  const tryPlace = (pt: Point, checkNodes: boolean): BoxRect | null => {
    const box = makeCenteredBox(pt, size);
    if (placedLabels.some((p) => boxesOverlap(box, p, 5))) return null;
    if (checkNodes && allNodes.some((n) => boxesOverlap(box, n, 12))) return null;
    return box;
  };

  for (const shift of perpShifts) {
    for (const c of axisCoords) {
      const pt =
        orientation === "vertical"
          ? { x: railCoord + shift, y: Math.round(c) }
          : { x: Math.round(c), y: railCoord + shift };
      const box = tryPlace(pt, true);
      if (box) {
        placedLabels.push(box);
        return { point: pt, rect: box };
      }
    }
  }

  for (let step = 1; step <= 32; step += 1) {
    for (const dir of [1, -1] as const) {
      const c = (lo + hi) / 2 + dir * step * (orientation === "vertical" ? 30 : 96);
      const pt =
        orientation === "vertical"
          ? { x: railCoord, y: Math.round(c) }
          : { x: Math.round(c), y: railCoord };
      const box = tryPlace(pt, false);
      if (box) {
        placedLabels.push(box);
        return { point: pt, rect: box };
      }
    }
  }

  const fallbackPt =
    orientation === "vertical"
      ? { x: railCoord, y: Math.round((lo + hi) / 2) }
      : { x: Math.round((lo + hi) / 2), y: railCoord };
  const fallbackBox = makeCenteredBox(fallbackPt, size);
  placedLabels.push(fallbackBox);
  return { point: fallbackPt, rect: fallbackBox };
}

export function placeForwardLabel(params: {
  label: string;
  bezier: CubicBezierSpec;
  preferredT: number;
  direction: RoutingDirection;
  placedLabels: BoxRect[];
  allNodes: Rect[];
}): { labelT: number; point: Point; rect: BoxRect } {
  const { label, bezier, preferredT, direction, placedLabels, allNodes } = params;
  const size = estimateLabelSize(label);
  const tCandidates = [preferredT, 0.5, 0.34, 0.66, 0.25, 0.75, 0.42, 0.58, 0.18, 0.82];
  const yShifts = direction === "TB" ? [0, -18, 18, -36, 36, -54, 54] : [0, -24, 24, -48, 48];
  const xShifts = direction === "TB" ? [0, -34, 34, -72, 72, -110, 110] : [0, -24, 24, -56, 56];

  for (const checkNodes of [true, false]) {
    for (const sx of xShifts) {
      for (const sy of yShifts) {
        for (const t of tCandidates) {
          const base = evalCubicBezier(bezier, t);
          const pt = { x: Math.round(base.x + sx), y: Math.round(base.y + sy) };
          const box = makeCenteredBox(pt, size);
          if (placedLabels.some((p) => boxesOverlap(box, p, 4))) continue;
          if (checkNodes && allNodes.some((n) => boxesOverlap(box, n, 10))) continue;
          placedLabels.push(box);
          return { labelT: t, point: pt, rect: box };
        }
      }
    }
  }

  const base = evalCubicBezier(bezier, preferredT);
  const fallbackPt = { x: Math.round(base.x), y: Math.round(base.y) };
  const fallbackBox = makeCenteredBox(fallbackPt, size);
  placedLabels.push(fallbackBox);
  return { labelT: preferredT, point: fallbackPt, rect: fallbackBox };
}
