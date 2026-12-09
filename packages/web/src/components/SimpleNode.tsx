import { useEffect, useState } from "react";
import { Handle, NodeToolbar, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import type { FlowNode, StepStatus } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { getLensCategory, LENS_DRAG_MIME } from "../utils/flowNodes.js";
import type { LayoutDirection } from "../utils/graphLayout.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";

export interface SimpleNodeData extends Record<string, unknown> {
  node: FlowNode;
  lenses: ResolvedLens[];
  direction: LayoutDirection;
  editable: boolean;
  canDelete?: boolean;
  effectiveProvider?: string;
  runtimeStatus?: StepStatus;
  visitCount?: number;
  runtimeDurationMs?: number;
  onAttachLens?: (nodeId: string, lensId: string) => void;
  onRemoveLens?: (nodeId: string, lensId: string) => void;
  onOpenLensPicker?: (nodeId: string) => void;
  onInspectLens?: (nodeId: string, lensId: string) => void;
  onDuplicateNode?: (nodeId: string) => void;
  onDeleteNode?: (nodeId: string) => void;
}

export type SimpleFlowNode = Node<SimpleNodeData, "simpleNode">;

export function SimpleNode({ id, data, selected }: NodeProps<SimpleFlowNode>) {
  const { m, stepTitle } = useI18n();
  const updateNodeInternals = useUpdateNodeInternals();
  const [dragOver, setDragOver] = useState(false);

  const { node, direction, editable } = data;
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, direction, updateNodeInternals]);
  const lensMap = new Map(data.lenses.map((l) => [l.id, l]));
  const supportsLenses = node.kind !== "gate" && node.kind !== "check";
  const targetPos = direction === "TB" ? Position.Top : Position.Left;
  const sourcePos = direction === "TB" ? Position.Bottom : Position.Right;
  const attachedLenses = node.lenses ?? [];

  const classes = [
    "flow-node",
    "sf-rf-node",
    `type-${node.kind}`,
    selected ? "selected" : "",
    dragOver ? "drag-over" : "",
    data.runtimeStatus ? `status-${data.runtimeStatus}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={classes}
      onDragOver={(e) => {
        if (!editable || !supportsLenses) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => {
        if (dragOver) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!editable || !supportsLenses) return;
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        const lensId = e.dataTransfer.getData(LENS_DRAG_MIME) || e.dataTransfer.getData("text/plain");
        if (lensId && data.onAttachLens) {
          data.onAttachLens(node.id, lensId.trim());
        }
      }}
    >
      {editable && (
        <NodeToolbar isVisible={Boolean(selected)} position={Position.Top} offset={8}>
          <div className="sf-node-actionbar nopan nodrag">
            {supportsLenses && data.onOpenLensPicker && (
              <button
                type="button"
                className="sf-node-action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onOpenLensPicker?.(node.id);
                }}
              >
                + {m.studio.addLensShort}
              </button>
            )}
            {data.onDuplicateNode && (
              <button
                type="button"
                className="sf-node-action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onDuplicateNode?.(node.id);
                }}
              >
                {m.canvas.duplicateNode}
              </button>
            )}
            {data.canDelete && data.onDeleteNode && (
              <button
                type="button"
                className="sf-node-action-btn danger"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onDeleteNode?.(node.id);
                }}
              >
                {m.canvas.deleteNode}
              </button>
            )}
          </div>
        </NodeToolbar>
      )}

      <Handle id="main-in" type="target" position={targetPos} className="sf-handle" />
      <Handle id="main-out" type="source" position={sourcePos} className="sf-handle" />
      <Handle id="side-left-in" type="target" position={Position.Left} className="sf-side-handle" />
      <Handle id="side-left-out" type="source" position={Position.Left} className="sf-side-handle" />
      <Handle id="side-right-in" type="target" position={Position.Right} className="sf-side-handle" />
      <Handle id="side-right-out" type="source" position={Position.Right} className="sf-side-handle" />
      <Handle id="side-top-in" type="target" position={Position.Top} className="sf-side-handle" />
      <Handle id="side-top-out" type="source" position={Position.Top} className="sf-side-handle" />
      <Handle id="side-bottom-in" type="target" position={Position.Bottom} className="sf-side-handle" />
      <Handle id="side-bottom-out" type="source" position={Position.Bottom} className="sf-side-handle" />

      <div className="sf-node-header">
        <div className="sf-node-title-wrap">
          <span className={`sf-kind-dot kind-${node.kind}`} title={m.nodeType[node.kind]} />
          <div className="sf-node-title" title={`${stepTitle(node.id, node.name)} (${node.id})`}>
            {stepTitle(node.id, node.name)}
          </div>
        </div>
        {data.runtimeStatus ? (
          <span className={`badge badge-${data.runtimeStatus}`} style={{ fontSize: "0.67rem" }}>
            {m.status[data.runtimeStatus]}
          </span>
        ) : (
          <span className="sf-node-tag">{m.nodeType[node.kind]}</span>
        )}
      </div>

      <div className="sf-node-meta">
        {node.kind === "check" && node.cmd && node.cmd.length > 0 && (
          <span className="sf-node-tag" title={node.cmd.join(" ")}>
            {node.cmd.join(" ").slice(0, 32)}
            {node.cmd.join(" ").length > 32 ? "…" : ""}
          </span>
        )}
        {node.provider && <span className="sf-node-tag">{node.provider}</span>}
        {!node.provider && data.runtimeStatus && data.effectiveProvider && (
          <span className="sf-node-tag">{data.effectiveProvider}</span>
        )}
        {node.readonly && node.kind === "agent" && (
          <span className="sf-node-tag">{m.studio.readonlyTag}</span>
        )}
        {node.session_mode && node.session_mode !== "fresh" && node.kind !== "gate" && node.kind !== "check" && (
          <span className="sf-node-tag">{m.sessionMode[node.session_mode]}</span>
        )}
        {data.visitCount !== undefined && data.visitCount > 1 && (
          <span className="sf-node-tag">×{data.visitCount}</span>
        )}
        {data.runtimeDurationMs !== undefined && (
          <span className="sf-node-tag">{(data.runtimeDurationMs / 1000).toFixed(1)}s</span>
        )}
      </div>

      {supportsLenses && (attachedLenses.length > 0 || editable) && (
        <div className="sf-node-lenses">
          {attachedLenses.map((lid) => {
            const lens = lensMap.get(lid);
            const cat = getLensCategory(lens);
            return (
              <span
                key={lid}
                className="lens-pill nopan nodrag"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onInspectLens?.(node.id, lid);
                }}
                title={lens?.description || lid}
              >
                <span className={`lens-pill-dot dot-${cat}`} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {lens?.name ?? lid}
                </span>
                {editable && data.onRemoveLens && (
                  <button
                    type="button"
                    className="lens-pill-remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onRemoveLens?.(node.id, lid);
                    }}
                    title={m.inspector.remove}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
          {editable && data.onOpenLensPicker && (
            <button
              type="button"
              className="sf-lens-add-btn nopan nodrag"
              onClick={(e) => {
                e.stopPropagation();
                data.onOpenLensPicker?.(node.id);
              }}
            >
              {dragOver ? m.studio.dropLensHere : `+ ${m.studio.addLensShort}`}
            </button>
          )}
        </div>
      )}

    </div>
  );
}
