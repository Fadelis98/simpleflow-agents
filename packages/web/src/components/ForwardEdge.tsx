import { BaseEdge, EdgeLabelRenderer, type Edge, type EdgeProps } from "@xyflow/react";
import {
  buildCubicBezierPath,
  computeForwardBezier,
  evalCubicBezier,
  type RoutingDirection,
} from "../utils/edgeRouting.js";

export interface ForwardEdgeData extends Record<string, unknown> {
  direction: RoutingDirection;
  lateralOffset?: number;
  deflectCoord?: number;
  labelT?: number;
  labelX?: number;
  labelY?: number;
  underlyingEdgeIds?: string[];
  labelTextColor?: string;
  labelBgColor?: string;
  isContext?: boolean;
}

export type ForwardFlowEdge = Edge<ForwardEdgeData, "forwardEdge">;

export function ForwardEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  style,
  markerEnd,
  data,
}: EdgeProps<ForwardFlowEdge>) {
  const direction = data?.direction ?? "TB";
  const bezier = computeForwardBezier({
    sourceX,
    sourceY,
    targetX,
    targetY,
    direction,
    lateralOffset: data?.lateralOffset ?? 0,
    deflectCoord: data?.deflectCoord,
  });

  const edgePath = buildCubicBezierPath(bezier);
  const fallbackPt = evalCubicBezier(bezier, data?.labelT ?? 0.5);
  const labelX = data?.labelX ?? fallbackPt.x;
  const labelY = data?.labelY ?? fallbackPt.y;

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} />
      {label && (
        <EdgeLabelRenderer>
          <div
            className={`sf-edge-label nodrag nopan${data?.isContext ? " is-context" : ""}`}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              color: data?.labelTextColor,
              background: data?.labelBgColor,
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
