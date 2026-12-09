import { BaseEdge, EdgeLabelRenderer, type Edge, type EdgeProps } from "@xyflow/react";
import { buildBackEdgePoints, buildRoundedOrthogonalPath } from "../utils/edgeRouting.js";

export interface BackEdgeData extends Record<string, unknown> {
  railCoord: number;
  orientation: "vertical" | "horizontal";
  exitGutterCoord?: number;
  entryGutterCoord?: number;
  labelX?: number;
  labelY?: number;
  underlyingEdgeIds?: string[];
  labelTextColor?: string;
  labelBgColor?: string;
  isContext?: boolean;
}

export type BackFlowEdge = Edge<BackEdgeData, "backEdge">;

export function BackEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  style,
  markerEnd,
  data,
}: EdgeProps<BackFlowEdge>) {
  const orientation = data?.orientation ?? "vertical";
  const railCoord =
    data?.railCoord ?? (orientation === "vertical" ? Math.min(sourceX, targetX) - 60 : Math.min(sourceY, targetY) - 60);

  const points = buildBackEdgePoints({
    sourceX,
    sourceY,
    targetX,
    targetY,
    railCoord,
    orientation,
    exitGutterCoord: data?.exitGutterCoord,
    entryGutterCoord: data?.entryGutterCoord,
  });

  const edgePath = buildRoundedOrthogonalPath(points, 14);
  const labelX = data?.labelX ?? (orientation === "vertical" ? railCoord : (sourceX + targetX) / 2);
  const labelY = data?.labelY ?? (orientation === "vertical" ? (sourceY + targetY) / 2 : railCoord);

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} />
      {label && (
        <EdgeLabelRenderer>
          <div
            className={`sf-back-edge-label nodrag nopan${data?.isContext ? " is-context" : ""}`}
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
