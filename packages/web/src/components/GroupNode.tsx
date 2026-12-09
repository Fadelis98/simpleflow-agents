import { useEffect } from "react";
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import type { FlowGroup } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { extractGroupIdFromCanvasNodeId, groupCanvasNodeId } from "../utils/edgeGeometry.js";
import type { LayoutDirection } from "../utils/graphLayout.js";

export { extractGroupIdFromCanvasNodeId, groupCanvasNodeId };

export interface GroupNodeData extends Record<string, unknown> {
  group: FlowGroup;
  direction: LayoutDirection;
  editable: boolean;
  onUngroup?: (groupId: string) => void;
}

export type GroupFlowNode = Node<GroupNodeData, "groupNode">;

export function GroupNode({ id, data }: NodeProps<GroupFlowNode>) {
  const { m } = useI18n();
  const updateNodeInternals = useUpdateNodeInternals();
  const { group, direction, editable } = data;
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, direction, updateNodeInternals]);
  const targetPos = direction === "TB" ? Position.Top : Position.Left;
  const sourcePos = direction === "TB" ? Position.Bottom : Position.Right;

  return (
    <div className="sf-group-node">
      <Handle id="main-in" type="target" position={targetPos} className="sf-handle sf-group-handle" />
      <Handle id="main-out" type="source" position={sourcePos} className="sf-handle sf-group-handle" />

      {/* Side handles for side-routed back-edges */}
      <Handle id="side-left-in" type="target" position={Position.Left} className="sf-side-handle" />
      <Handle id="side-left-out" type="source" position={Position.Left} className="sf-side-handle" />
      <Handle id="side-right-in" type="target" position={Position.Right} className="sf-side-handle" />
      <Handle id="side-right-out" type="source" position={Position.Right} className="sf-side-handle" />
      <Handle id="side-top-in" type="target" position={Position.Top} className="sf-side-handle" />
      <Handle id="side-top-out" type="source" position={Position.Top} className="sf-side-handle" />
      <Handle id="side-bottom-in" type="target" position={Position.Bottom} className="sf-side-handle" />
      <Handle id="side-bottom-out" type="source" position={Position.Bottom} className="sf-side-handle" />

      <div className="sf-group-header">
        <div className="sf-group-title-wrap">
          <span className="sf-group-title">{group.name || group.id}</span>
          <span className="sf-group-count">{group.nodeIds.length}</span>
        </div>
        {editable && data.onUngroup && (
          <button
            type="button"
            className="sf-group-ungroup-btn nodrag nopan"
            onClick={(e) => {
              e.stopPropagation();
              data.onUngroup?.(group.id);
            }}
            title={m.canvas.ungroup}
          >
            ⊞ {m.canvas.ungroup}
          </button>
        )}
      </div>
    </div>
  );
}
