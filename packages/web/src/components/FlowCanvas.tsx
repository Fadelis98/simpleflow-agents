import { useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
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
import { autoGroupFlow, hasAutoGroupCandidates, ungroupFlow } from "@simpleflow/core/dsl";
import { useI18n } from "../i18n/index.js";
import { useTheme } from "../theme/index.js";
import { buildCanvasEdges, type ContextEdgeMode } from "../utils/canvasEdges.js";
import {
  addEdgeToFlow,
  addNodeToFlow,
  autoLayoutFlow,
  computeGroupBoxes,
  computeLayout,
  deleteEdgeFromFlow,
  deleteNodeFromFlow,
  duplicateNodeInFlow,
  getNodeSize,
  shiftGroupNodesInFlow,
  updateNodeInFlow,
  type LayoutDirection,
  type NodeSize,
} from "../utils/graphLayout.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";
import { BackEdge } from "./BackEdge.js";
import { CanvasHud } from "./CanvasHud.js";
import { ForwardEdge } from "./ForwardEdge.js";
import {
  extractGroupIdFromCanvasNodeId,
  groupCanvasNodeId,
  GroupNode,
  type GroupFlowNode,
} from "./GroupNode.js";
import { SimpleNode, type SimpleFlowNode } from "./SimpleNode.js";

type CanvasNode = SimpleFlowNode | GroupFlowNode;

const NODE_TYPES = { simpleNode: SimpleNode, groupNode: GroupNode };
const EDGE_TYPES = { backEdge: BackEdge, forwardEdge: ForwardEdge };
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
  const { conditionTitle } = useI18n();
  const { canvasPalette } = useTheme();
  const rf = useReactFlow();
  const [showMinimap, setShowMinimap] = useState(false);
  const [contextMode, setContextMode] = useState<ContextEdgeMode>("focus");
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>([]);

  const measuredSig = nodes
    .filter((n) => n.type === "simpleNode" && n.measured?.width && n.measured?.height)
    .map((n) => `${n.id}:${Math.round(n.measured!.width!)}x${Math.round(n.measured!.height!)}`)
    .sort()
    .join("|");

  const measuredSizes = useMemo(() => {
    const map = new Map<string, NodeSize>();
    for (const part of measuredSig ? measuredSig.split("|") : []) {
      const colon = part.lastIndexOf(":");
      const [w, h] = part.slice(colon + 1).split("x").map(Number);
      if (colon > 0 && w && h) map.set(part.slice(0, colon), { width: w, height: h });
    }
    return map;
  }, [measuredSig]);

  const sizeOptions = useMemo(() => ({ editable: props.editable, measuredSizes }), [props.editable, measuredSizes]);
  const positions = useMemo(() => computeLayout(props.flow, props.direction, sizeOptions), [props.flow, props.direction, sizeOptions]);
  const groupBoxes = useMemo(() => computeGroupBoxes(props.flow, positions, sizeOptions), [props.flow, positions, sizeOptions]);

  const canAutoGroup = useMemo(() => hasAutoGroupCandidates(props.flow), [props.flow]);
  const hasGroups = groupBoxes.length > 0;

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

  const handleAutoGroup = () => {
    if (!props.editable || !props.onChangeFlow) return;
    const grouped = autoGroupFlow(props.flow);
    if (grouped === props.flow) return;
    props.onChangeFlow(autoLayoutFlow(grouped, props.direction, sizeOptions));
    requestAnimationFrame(() => {
      void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 220 });
    });
  };

  const handleUngroup = (groupId?: string) => {
    if (!props.editable || !props.onChangeFlow) return;
    const ungrouped = ungroupFlow(props.flow, groupId);
    if (ungrouped === props.flow) return;
    props.onChangeFlow(autoLayoutFlow(ungrouped, props.direction, sizeOptions));
    requestAnimationFrame(() => {
      void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 220 });
    });
  };

  const derivedNodes: CanvasNode[] = useMemo(() => {
    const runningSet = new Set(
      (props.runState?.status === "RUNNING" && props.runState.currentStep
        ? props.runState.currentStep.split(",")
        : []
      ).filter(Boolean)
    );
    const canDelete = props.flow.nodes.length > 1;

    const boxByGroupId = new Map(groupBoxes.map((b) => [b.group.id, b]));
    const ownerGroupByNodeId = new Map<string, string>();
    for (const box of groupBoxes) {
      for (const nid of box.group.nodeIds) {
        ownerGroupByNodeId.set(nid, box.group.id);
      }
    }

    const parentNodes: GroupFlowNode[] = groupBoxes.map((box) => ({
      id: groupCanvasNodeId(box.group.id),
      type: "groupNode",
      position: { x: box.x, y: box.y },
      style: { width: box.width, height: box.height },
      initialWidth: box.width,
      initialHeight: box.height,
      selectable: false,
      zIndex: -1,
      data: {
        group: box.group,
        direction: props.direction,
        editable: props.editable,
        onUngroup: (gid) => handleUngroup(gid),
      },
    }));

    const childNodes: SimpleFlowNode[] = props.flow.nodes.map((node) => {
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

      const absPos = positions.get(node.id) ?? { x: 40, y: 40 };
      const size = getNodeSize(node, measuredSizes, props.editable);
      const ownerGroupId = ownerGroupByNodeId.get(node.id);
      const ownerBox = ownerGroupId ? boxByGroupId.get(ownerGroupId) : undefined;

      return {
        id: node.id,
        type: "simpleNode",
        ...(ownerBox
          ? {
              parentId: groupCanvasNodeId(ownerBox.group.id),
              position: {
                x: Math.round(absPos.x - ownerBox.x),
                y: Math.round(absPos.y - ownerBox.y),
              },
            }
          : {
              position: absPos,
            }),
        initialWidth: size.width,
        initialHeight: size.height,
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
          onAttachLens: props.onAttachLens,
          onRemoveLens: props.onRemoveLens,
          onOpenLensPicker: props.onOpenLensPicker,
          onInspectLens: props.onInspectLens,
          onDuplicateNode: handleDuplicateNode,
          onDeleteNode: handleDeleteSingleNode,
        },
      };
    });

    return [...parentNodes, ...childNodes];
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
    groupBoxes,
    measuredSizes,
  ]);

  useEffect(() => {
    setNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      return derivedNodes.map((next) => {
        const existing = prevMap.get(next.id);
        return existing && existing.type === next.type && next.type !== "groupNode"
          ? {
              ...next,
              measured: existing.measured,
            }
          : next;
      });
    });
  }, [derivedNodes, setNodes]);

  useEffect(() => {
    let innerId = 0;
    const outerId = requestAnimationFrame(() => {
      innerId = requestAnimationFrame(() => {
        void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 180 });
      });
    });
    return () => {
      cancelAnimationFrame(outerId);
      if (innerId) cancelAnimationFrame(innerId);
    };
  }, [props.flow.id, props.direction, rf]);

  const rfEdges: Edge[] = useMemo(
    () =>
      buildCanvasEdges({
        flow: props.flow,
        direction: props.direction,
        positions,
        groupBoxes,
        measuredSizes,
        editable: props.editable,
        contextMode,
        runState: props.runState,
        selectedNodeId: props.selectedNodeId,
        selectedEdgeId: props.selectedEdgeId,
        hoveredNodeId,
        hoveredEdgeId,
        conditionTitle,
        canvasPalette,
      }),
    [
      props.flow,
      props.direction,
      positions,
      groupBoxes,
      measuredSizes,
      props.editable,
      contextMode,
      props.runState,
      props.selectedNodeId,
      props.selectedEdgeId,
      hoveredNodeId,
      hoveredEdgeId,
      conditionTitle,
      canvasPalette,
    ]
  );

  const handleConnect = (conn: Connection) => {
    if (!props.editable || !props.onChangeFlow || !conn.source || !conn.target) return;
    const srcGroup = extractGroupIdFromCanvasNodeId(conn.source);
    const tgtGroup = extractGroupIdFromCanvasNodeId(conn.target);
    const sources = srcGroup
      ? (props.flow.groups ?? []).find((g) => g.id === srcGroup)?.nodeIds ?? []
      : [conn.source];
    const targets = tgtGroup
      ? (props.flow.groups ?? []).find((g) => g.id === tgtGroup)?.nodeIds ?? []
      : [conn.target];
    if (sources.length === 0 || targets.length === 0) return;

    let nextFlow = props.flow;
    let lastEdgeId: string | null = null;
    for (const s of sources) {
      for (const t of targets) {
        if (s === t) continue;
        const added = addEdgeToFlow(nextFlow, s, t);
        nextFlow = added.flow;
        lastEdgeId = added.edgeId;
      }
    }
    props.onChangeFlow(nextFlow);
    props.onSelectNode(null);
    props.onSelectEdge(lastEdgeId);
  };

  const handleNodeClick: NodeMouseHandler = (_evt, node) => {
    if (extractGroupIdFromCanvasNodeId(node.id)) return;
    props.onSelectEdge(null);
    props.onSelectNode(node.id);
  };

  const handleEdgeClick: EdgeMouseHandler = (_evt, edge) => {
    props.onSelectNode(null);
    const underlying = (edge.data as { underlyingEdgeIds?: string[] } | undefined)?.underlyingEdgeIds;
    props.onSelectEdge(underlying?.[0] ?? edge.id);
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
      props.onChangeFlow(autoLayoutFlow(props.flow, props.direction, sizeOptions));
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
        edgeTypes={EDGE_TYPES}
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
        onNodeMouseEnter={(_evt, node) => {
          if (!extractGroupIdFromCanvasNodeId(node.id)) setHoveredNodeId(node.id);
        }}
        onNodeMouseLeave={(_evt, node) => {
          setHoveredNodeId((prev) => (prev === node.id ? null : prev));
        }}
        onEdgeMouseEnter={(_evt, edge) => setHoveredEdgeId(edge.id)}
        onEdgeMouseLeave={(_evt, edge) => {
          setHoveredEdgeId((prev) => (prev === edge.id ? null : prev));
        }}
        onPaneClick={() => {
          props.onSelectNode(null);
          props.onSelectEdge(null);
        }}
        onNodeDragStop={(_evt, node) => {
          if (!props.editable || !props.onChangeFlow) return;
          const groupId = extractGroupIdFromCanvasNodeId(node.id);
          if (groupId) {
            const box = groupBoxes.find((b) => b.group.id === groupId);
            if (!box) return;
            const dx = Math.round(node.position.x - box.x);
            const dy = Math.round(node.position.y - box.y);
            if (dx !== 0 || dy !== 0) {
              props.onChangeFlow(shiftGroupNodesInFlow(props.flow, groupId, dx, dy, positions));
            }
            return;
          }

          const parentGroupId = node.parentId ? extractGroupIdFromCanvasNodeId(node.parentId) : null;
          const parentBox = parentGroupId ? groupBoxes.find((b) => b.group.id === parentGroupId) : undefined;
          const absX = parentBox ? Math.round(parentBox.x + node.position.x) : Math.round(node.position.x);
          const absY = parentBox ? Math.round(parentBox.y + node.position.y) : Math.round(node.position.y);

          props.onChangeFlow(
            updateNodeInFlow(props.flow, node.id, {
              pos: { x: absX, y: absY },
            })
          );
        }}
        onNodesDelete={(deleted) => {
          if (!props.editable || !props.onChangeFlow) return;
          let next = props.flow;
          for (const d of deleted) {
            if (extractGroupIdFromCanvasNodeId(d.id)) continue;
            next = deleteNodeFromFlow(next, d.id);
          }
          props.onChangeFlow(next);
          props.onSelectNode(null);
        }}
        onEdgesDelete={(deleted) => {
          if (!props.editable || !props.onChangeFlow) return;
          let next = props.flow;
          for (const d of deleted) {
            const underlying = (d.data as { underlyingEdgeIds?: string[] } | undefined)?.underlyingEdgeIds;
            for (const eid of underlying ?? [d.id]) {
              next = deleteEdgeFromFlow(next, eid);
            }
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

      <CanvasHud
        editable={props.editable}
        canAutoGroup={canAutoGroup}
        hasGroups={hasGroups}
        direction={props.direction}
        contextMode={contextMode}
        showMinimap={showMinimap}
        onAddNode={handleAddNode}
        onAutoGroup={handleAutoGroup}
        onUngroupAll={() => handleUngroup()}
        onDirectionChange={props.onDirectionChange}
        onContextModeChange={setContextMode}
        onAutoLayout={handleAutoLayout}
        onFitView={() => void rf.fitView({ ...FIT_VIEW_OPTIONS, duration: 200 })}
        onToggleMinimap={() => setShowMinimap((v) => !v)}
      />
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
