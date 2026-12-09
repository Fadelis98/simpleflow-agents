export type RoutingDirection = "TB" | "LR";
export type BackEdgeSide = "left" | "right" | "top" | "bottom";

export interface NodeSize {
  width: number;
  height: number;
}

export interface Rect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface CubicBezierSpec {
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
}

/**
 * Identify cycle back-edges for Dagre layout using entry-rooted BFS depth
 * plus DFS ancestor tracking so acyclic graphs and rooted cycles are invariant
 * to node declaration order in `.sf` files.
 */
export function detectLayoutBackEdges(
  unitIds: string[],
  edges: Array<{ from: string; to: string }>
): Set<string> {
  const unitSet = new Set(unitIds);
  const canonicalUnits = [...unitIds].sort();
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const id of canonicalUnits) {
    adj.set(id, []);
    inDegree.set(id, 0);
  }

  const dedupEdges: Array<{ from: string; to: string }> = [];
  const seenEdge = new Set<string>();
  for (const e of edges) {
    if (!unitSet.has(e.from) || !unitSet.has(e.to)) continue;
    const key = `${e.from}->${e.to}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    dedupEdges.push(e);
    if (e.from !== e.to) {
      adj.get(e.from)!.push(e.to);
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
  }
  for (const neighbors of adj.values()) {
    neighbors.sort();
  }

  let entries = canonicalUnits.filter((id) => (inDegree.get(id) ?? 0) === 0);
  if (entries.length === 0 && canonicalUnits[0]) {
    entries = [canonicalUnits[0]];
  }

  const depth = new Map<string, number>();
  const bfsQueue: string[] = [];
  for (const root of entries) {
    depth.set(root, 0);
    bfsQueue.push(root);
  }
  while (bfsQueue.length > 0) {
    const cur = bfsQueue.shift()!;
    const nextDepth = (depth.get(cur) ?? 0) + 1;
    for (const nxt of adj.get(cur) ?? []) {
      if (!depth.has(nxt)) {
        depth.set(nxt, nextDepth);
        bfsQueue.push(nxt);
      }
    }
  }

  const canReach = (start: string, target: string): boolean => {
    if (start === target) return true;
    const seen = new Set<string>([start]);
    const q = [start];
    while (q.length > 0) {
      const cur = q.shift()!;
      for (const nxt of adj.get(cur) ?? []) {
        if (nxt === target) return true;
        if (!seen.has(nxt)) {
          seen.add(nxt);
          q.push(nxt);
        }
      }
    }
    return false;
  };

  const backEdges = new Set<string>();
  for (const e of dedupEdges) {
    const key = `${e.from}->${e.to}`;
    if (e.from === e.to) {
      backEdges.add(key);
      continue;
    }
    const dFrom = depth.get(e.from);
    const dTo = depth.get(e.to);
    if (dFrom !== undefined && dTo !== undefined && dTo < dFrom && canReach(e.to, e.from)) {
      backEdges.add(key);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (u: string) => {
    visiting.add(u);
    for (const v of adj.get(u) ?? []) {
      const key = `${u}->${v}`;
      if (backEdges.has(key)) continue;
      if (visiting.has(v)) backEdges.add(key);
      else if (!visited.has(v)) dfs(v);
    }
    visiting.delete(u);
    visited.add(u);
  };

  for (const root of entries) if (!visited.has(root)) dfs(root);
  for (const id of canonicalUnits) if (!visited.has(id)) dfs(id);

  return backEdges;
}

export function isSpatialBackEdge(
  source: Rect,
  target: Rect,
  direction: RoutingDirection,
  tolerance = 8
): boolean {
  if (source.id === target.id) return true;
  if (direction === "TB") {
    return target.y + target.height / 2 <= source.y + source.height / 2 + tolerance;
  }
  return target.x + target.width / 2 <= source.x + source.width / 2 + tolerance;
}

export function estimateLabelSize(label: string): { width: number; height: number } {
  let width = 0;
  for (const ch of label) {
    width += ch.charCodeAt(0) > 255 ? 12.2 : 6.9;
  }
  return { width: Math.max(46, Math.ceil(width + 18)), height: 25 };
}

export function makeCenteredBox(center: Point, size: { width: number; height: number }): BoxRect {
  return {
    x: center.x - size.width / 2,
    y: center.y - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

export function boxesOverlap(a: BoxRect, b: BoxRect, pad = 4): boolean {
  return (
    a.x - pad < b.x + b.width &&
    a.x + a.width + pad > b.x &&
    a.y - pad < b.y + b.height &&
    a.y + a.height + pad > b.y
  );
}

export function pointInRect(p: Point, rect: BoxRect, pad = 6): boolean {
  return (
    p.x >= rect.x - pad &&
    p.x <= rect.x + rect.width + pad &&
    p.y >= rect.y - pad &&
    p.y <= rect.y + rect.height + pad
  );
}

export function segmentIntersectsRect(p1: Point, p2: Point, rect: BoxRect, pad = 6): boolean {
  const minX = rect.x - pad;
  const maxX = rect.x + rect.width + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.height + pad;

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  let t0 = 0;
  let t1 = 1;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  return (
    clip(-dx, p1.x - minX) &&
    clip(dx, maxX - p1.x) &&
    clip(-dy, p1.y - minY) &&
    clip(dy, maxY - p1.y) &&
    t0 <= t1
  );
}

export function buildBackEdgePoints(params: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  railCoord: number;
  orientation: "vertical" | "horizontal";
  exitGutterCoord?: number;
  entryGutterCoord?: number;
}): Point[] {
  const { sourceX, sourceY, targetX, targetY, railCoord, orientation, exitGutterCoord, entryGutterCoord } = params;
  const pts: Point[] = [{ x: sourceX, y: sourceY }];

  if (orientation === "vertical") {
    if (exitGutterCoord !== undefined) {
      pts.push({ x: sourceX, y: exitGutterCoord }, { x: railCoord, y: exitGutterCoord });
    } else {
      pts.push({ x: railCoord, y: sourceY });
    }
    if (entryGutterCoord !== undefined) {
      pts.push({ x: railCoord, y: entryGutterCoord }, { x: targetX, y: entryGutterCoord });
    } else {
      pts.push({ x: railCoord, y: targetY });
    }
  } else {
    if (exitGutterCoord !== undefined) {
      pts.push({ x: exitGutterCoord, y: sourceY }, { x: exitGutterCoord, y: railCoord });
    } else {
      pts.push({ x: sourceX, y: railCoord });
    }
    if (entryGutterCoord !== undefined) {
      pts.push({ x: entryGutterCoord, y: railCoord }, { x: entryGutterCoord, y: targetY });
    } else {
      pts.push({ x: targetX, y: railCoord });
    }
  }

  pts.push({ x: targetX, y: targetY });
  return pts;
}

export function buildRoundedOrthogonalPath(points: Point[], radius = 14): string {
  if (points.length < 2) return "";
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const p0 = points[i - 1]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const dx1 = p1.x - p0.x;
    const dy1 = p1.y - p0.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = p2.x - p1.x;
    const dy2 = p2.y - p1.y;
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      d += ` L ${p1.x} ${p1.y}`;
      continue;
    }
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const ax = p1.x - (dx1 / len1) * r;
    const ay = p1.y - (dy1 / len1) * r;
    const bx = p1.x + (dx2 / len2) * r;
    const by = p1.y + (dy2 / len2) * r;
    d += ` L ${ax} ${ay} Q ${p1.x} ${p1.y} ${bx} ${by}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last.x} ${last.y}`;
  return d;
}

export function computeForwardBezier(params: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  direction: RoutingDirection;
  lateralOffset?: number;
  deflectCoord?: number;
}): CubicBezierSpec {
  const { sourceX, sourceY, targetX, targetY, direction, lateralOffset = 0, deflectCoord } = params;
  const p0 = { x: sourceX, y: sourceY };
  const p3 = { x: targetX, y: targetY };

  if (direction === "TB") {
    const dy = Math.max(40, Math.abs(targetY - sourceY));
    const ctrlDy = Math.min(dy * 0.5, 160);
    if (deflectCoord !== undefined) {
      return {
        p0,
        p1: { x: deflectCoord, y: sourceY + dy * 0.25 },
        p2: { x: deflectCoord, y: targetY - dy * 0.25 },
        p3,
      };
    }
    const dx = targetX - sourceX;
    const len = Math.hypot(dx, targetY - sourceY) || 1;
    const nx = -(targetY - sourceY) / len;
    const ny = dx / len;
    return {
      p0,
      p1: { x: sourceX + nx * lateralOffset, y: sourceY + ctrlDy + ny * lateralOffset },
      p2: { x: targetX + nx * lateralOffset, y: targetY - ctrlDy + ny * lateralOffset },
      p3,
    };
  }

  const dx = Math.max(40, Math.abs(targetX - sourceX));
  const ctrlDx = Math.min(dx * 0.5, 160);
  if (deflectCoord !== undefined) {
    return {
      p0,
      p1: { x: sourceX + dx * 0.25, y: deflectCoord },
      p2: { x: targetX - dx * 0.25, y: deflectCoord },
      p3,
    };
  }
  const dy = targetY - sourceY;
  const len = Math.hypot(targetX - sourceX, dy) || 1;
  const nx = -dy / len;
  const ny = (targetX - sourceX) / len;
  return {
    p0,
    p1: { x: sourceX + ctrlDx + nx * lateralOffset, y: sourceY + ny * lateralOffset },
    p2: { x: targetX - ctrlDx + nx * lateralOffset, y: targetY + ny * lateralOffset },
    p3,
  };
}

export function evalCubicBezier(b: CubicBezierSpec, t: number): Point {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * b.p0.x + 3 * uu * t * b.p1.x + 3 * u * tt * b.p2.x + ttt * b.p3.x,
    y: uuu * b.p0.y + 3 * uu * t * b.p1.y + 3 * u * tt * b.p2.y + ttt * b.p3.y,
  };
}

export function groupCanvasNodeId(groupId: string): string {
  return `__group__:${groupId}`;
}

export function extractGroupIdFromCanvasNodeId(canvasNodeId: string): string | null {
  return canvasNodeId.startsWith("__group__:") ? canvasNodeId.slice("__group__:".length) : null;
}

export function buildCubicBezierPath(b: CubicBezierSpec): string {
  return `M ${b.p0.x} ${b.p0.y} C ${b.p1.x} ${b.p1.y}, ${b.p2.x} ${b.p2.y}, ${b.p3.x} ${b.p3.y}`;
}
