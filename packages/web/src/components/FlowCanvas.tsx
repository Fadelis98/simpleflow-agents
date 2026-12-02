import { useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeMouseHandler,
  type NodeMouseHandler,
} from "@xyflow/react";
import type { Flow, FlowNodeKind, RunState } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { useTheme } from "../theme/index.js";
import {
  addEdgeToFlow,
  addNodeToFlow,
  autoLayoutFlow,
  computeLayout,
  deleteEdgeFromFlow,
  deleteNodeFromFlow,
  duplicateNodeInFlow,
  NODE_HEIGHT,
  NODE_WIDTH,
  updateNodeInFlow,
  type LayoutDirection,
} from "../utils/graphLayout.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";
import { SimpleNode, type SimpleFlowNode } from "./SimpleNode.js";

const NODE_TYPES = { simpleNode: SimpleNode };
const FIT_VIEW_OPTIONS = { padding: 0.24, maxZoom: 0.92 };

interface FlowCanvasProps {
  flow: Flow;
  lenses: ResolvedLens[];
  editable: boolean;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  runState?: RunState | null;
  defaultCodingProvider?: string;
  defaultDecisionProvider?: string;
  direction: LayoutDirection;
  onDirectionChange: (dir: LayoutDirection) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onChangeFlow?: (nextFlow: Flow) => void;
  onAttachLens?: (nodeId: string, lensId: string) => void;
  onRemoveLens?: (nodeId: string, lensId: string) => void;
  onOpenLensPicker?: (nodeId: string) => void;
  onInspectLens?: (nodeId: string, lensId: string) => void;
}

function FlowCanvasInner(props: FlowCanvasProps) {
  const { m, conditionTitle } = useI18n();
  const { canvasPalette } = useTheme();
  const rf = useReactFlow();
  const [showMinimap, setShowMinimap] = useState(false);

  const positions = useMemo(
    () => computeLayout(props.flow, props.direction),
    [props.flow, props.direction]
  );

  const handleDuplicateNode = (nodeId: string) => {
    if (!props.editable || !props.onChangeFlow) return;
    const dup = duplicateNodeInFlow(props.flow, nodeId);
    if (!dup) return;
    props.onChangeFlow(dup.flow);
    props.onSelectEdge(null);
    props.onSelectNode(dup.nodeId);
  };

  const handleDeleteSingleNode = (nodeId: string) => {
    if (!props.editable || !props.onChangeFlow || props.flow.nodes.length <= 1) return;
    props.onChangeFlow(deleteNodeFromFlow(props.flow, nodeId));
    if (props.selectedNodeId === nodeId) props.onSelectNode(null);
  };

  const derivedNodes: SimpleFlowNode[] = useMemo(() => {
    const runningSet = new Set(
      (props.runState?.status === "RUNNING" && props.runState.currentStep
        ? props.runState.currentStep.split(",")
        : []
      ).filter(Boolean)
    );
    const canDelete = props.flow.nodes.length > 1;

    return props.flow.nodes.map((node) => {
      const rec = props.runState?.steps[node.id];
      const isRunningNow = runningSet.has(node.id) && !rec?.completedAt;
      const runtimeStatus = isRunningNow ? "RUNNING" : rec?.status;
      const visitCount = props.runState?.cursor?.nodeVisitCounts?.[node.id];
      const effectiveProvider =
        rec?.provider ??
        node.provider ??
        (node.kind === "synthesize"
          ? props.defaultDecisionProvider ?? props.flow.default_decision_provider
          : node.kind === "gate"
            ? undefined
            : props.defaultCodingProvider ?? props.flow.default_coding_provider);

      return {
        id: node.id,
        type: "simpleNode",
        position: positions.get(node.id) ?? { x: 40, y: 40 },
        initialWidth: NODE_WIDTH,
        initialHeight: NODE_HEIGHT,
        selected: props.selectedNodeId === node.id,
        data: {
          node,
          lenses: props.lenses,
          direction: props.direction,
          editable: props.editable,
          canDelete,
          effectiveProvider,
          runtimeStatus,
          visitCount,
          runtimeDurationMs: rec?.durationMs,
          runtimeNoop: rec?.noop,
          onAttachLens: props.onAttachLens,
          onRemoveLens: props.onRemoveLens,
          onOpenLensPicker: props.onOpenLensPicker,
          onInspectLens: props.onInspectLens,
          onDuplicateNode: handleDuplicateNode,
          onDeleteNode: handleDeleteSingleNode,
        },
      };
    });
  }, [
    props.flow,
    props.lenses,
    props.direction,
    props.editable,
    props.selectedNodeId,
    props.runState,
    props.defaultCodingProvider,
    props.defaultDecisionProvider,
    props.onAttachLens,
    props.onRemoveLens,
    props.onOpenLensPicker,
    props.onInspectLens,
    positions,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState<SimpleFlowNode>(derivedNodes);

  useEffect(() => {
    setNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      return derivedNodes.map((next) => {
        const existing = prevMap.get(next.id);
        return existing
          ? {
              ...next,
              measured: existing.measured,
              dragging: existing.dragging,
            }
          : next;
      });
    });
  }, [derivedNodes, setNodes]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 180 });
    });
    return () => cancelAnimationFrame(id);
  }, [props.flow.id, props.direction, rf]);

  const rfEdges: Edge[] = useMemo(() => {
    const nodeOrder = new Map(props.flow.nodes.map((n, i) => [n.id, i]));
    return props.flow.edges.map((edge) => {
      const isContext = edge.kind === "context";
      const fireCount = isContext ? 0 : (props.runState?.cursor?.edgeFireCounts?.[edge.id] ?? 0);
      const fired = fireCount > 0;
      const isSelected = props.selectedEdgeId === edge.id;
      const isBack = (nodeOrder.get(edge.to) ?? 0) <= (nodeOrder.get(edge.from) ?? 0);

      const parts: string[] = [];
      if (isContext) parts.push("context");
      if (edge.label) parts.push(edge.label);
      else if (!isContext && edge.when) parts.push(conditionTitle(edge.when));
      if (!isContext && edge.max !== undefined) parts.push(`≤${edge.max}`);
      if (fired) parts.push(`(${fireCount})`);

      const strokeColor = isSelected
        ? canvasPalette.edgeSelected
        : isContext
          ? "#0891b2"
          : fired
            ? canvasPalette.edgeFired
            : isBack
              ? canvasPalette.edgeBack
              : canvasPalette.edgeDefault;

      return {
        id: edge.id,
        source: edge.from,
        target: edge.to,
        selected: isSelected,
        animated: fired && props.runState?.status === "RUNNING",
        label: parts.join(" · ") || undefined,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: strokeColor,
          width: 17,
          height: 17,
        },
        style: {
          stroke: strokeColor,
          strokeWidth: isSelected || fired ? 2.2 : 1.5,
          strokeDasharray: isContext ? "6 4" : isBack ? "5 4" : undefined,
          opacity: isContext && !isSelected ? 0.85 : 1,
        },
        labelStyle: {
          fill: isSelected ? canvasPalette.labelTextSelected : canvasPalette.labelText,
          fontSize: 11,
          fontWeight: 500,
        },
        labelBgStyle: {
          fill: canvasPalette.labelBg,
          fillOpacity: 0.94,
        },
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 6,
      };
    });
  }, [props.flow, props.runState, props.selectedEdgeId, conditionTitle, canvasPalette]);

  const handleConnect = (conn: Connection) => {
    if (!props.editable || !props.onChangeFlow || !conn.source || !conn.target) return;
    const { flow: nextFlow, edgeId } = addEdgeToFlow(props.flow, conn.source, conn.target);
    props.onChangeFlow(nextFlow);
    props.onSelectNode(null);
    props.onSelectEdge(edgeId);
  };

  const handleNodeClick: NodeMouseHandler = (_evt, node) => {
    props.onSelectEdge(null);
    props.onSelectNode(node.id);
  };

  const handleEdgeClick: EdgeMouseHandler = (_evt, edge) => {
    props.onSelectNode(null);
    props.onSelectEdge(edge.id);
  };

  const handleAddNode = (kind: FlowNodeKind) => {
    if (!props.editable || !props.onChangeFlow) return;
    const { flow: nextFlow, nodeId } = addNodeToFlow(props.flow, kind);
    props.onChangeFlow(nextFlow);
    props.onSelectEdge(null);
    props.onSelectNode(nodeId);
  };

  const handleAutoLayout = () => {
    if (props.editable && props.onChangeFlow) {
      props.onChangeFlow(autoLayoutFlow(props.flow, props.direction));
    }
    requestAnimationFrame(() => {
      void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 240 });
    });
  };

  return (
    <div className="sf-reactflow-full">
      <ReactFlow
        nodes={nodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        nodesDraggable={props.editable}
        nodesConnectable={props.editable}
        elementsSelectable
        minZoom={0.35}
        maxZoom={1.8}
        deleteKeyCode={props.editable ? ["Backspace", "Delete"] : null}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        onConnect={handleConnect}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onPaneClick={() => {
          props.onSelectNode(null);
          props.onSelectEdge(null);
        }}
        onNodeDragStop={(_evt, node) => {
          if (!props.editable || !props.onChangeFlow) return;
          props.onChangeFlow(
            updateNodeInFlow(props.flow, node.id, {
              pos: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
            })
          );
        }}
        onNodesDelete={(deleted) => {
          if (!props.editable || !props.onChangeFlow) return;
          let next = props.flow;
          for (const d of deleted) {
            next = deleteNodeFromFlow(next, d.id);
          }
          props.onChangeFlow(next);
          props.onSelectNode(null);
        }}
        onEdgesDelete={(deleted) => {
          if (!props.editable || !props.onChangeFlow) return;
          let next = props.flow;
          for (const d of deleted) {
            next = deleteEdgeFromFlow(next, d.id);
          }
          props.onChangeFlow(next);
          props.onSelectEdge(null);
        }}
      >
        <Background gap={20} size={1.2} color={canvasPalette.dotColor} />
        <Controls position="bottom-left" showInteractive={false} />
        {showMinimap && (
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            style={{ background: canvasPalette.minimapBg, border: "1px solid var(--border)" }}
            nodeColor={canvasPalette.minimapNode}
            maskColor={canvasPalette.minimapMask}
          />
        )}
      </ReactFlow>

      <div className="sf-hud-island sf-hud-bottom-center">
        {props.editable && (
          <>
            {(["agent", "probe", "synthesize", "gate"] as FlowNodeKind[]).map((kind) => (
              <button
                key={kind}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleAddNode(kind)}
              >
                <span className={`sf-kind-dot kind-${kind}`} />+ {m.nodeType[kind]}
              </button>
            ))}
            <div className="sf-hud-divider" />
          </>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => props.onDirectionChange(props.direction === "TB" ? "LR" : "TB")}
        >
          {props.direction === "TB" ? "↕ TB" : "↔ LR"}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={handleAutoLayout}>
          ⊞ {m.canvas.autoLayout}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 200 })}
        >
          ⤢ {m.canvas.fitView}
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${showMinimap ? "active" : ""}`}
          onClick={() => setShowMinimap((v) => !v)}
        >
          {m.canvas.toggleMinimap}
        </button>
      </div>
    </div>
  );
}

export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
