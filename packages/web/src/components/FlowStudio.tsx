import { useEffect, useMemo, useState } from "react";
import type { Flow, FlowEdge, GateDecision, InlineLens, Lens, RunEvent, RunState } from "@simpleflow/core/contracts";
import {
  autoGroupFlow,
  FlowScriptSyntaxError,
  formatFlowScript,
  hasAutoGroupCandidates,
  parseFlowScript,
  ungroupFlow,
  validateFlowGraph,
} from "@simpleflow/core/dsl";
import { exportFlowScript, type ProviderInfo } from "../api/client.js";
import { useI18n } from "../i18n/index.js";
import {
  attachLensToNode,
  createNewFlowTemplate,
  deleteEdgeFromFlow,
  deleteNodeFromFlow,
  removeLensFromNode,
  updateEdgeInFlow,
  updateNodeInFlow,
  type LayoutDirection,
} from "../utils/graphLayout.js";
import {
  isUserOwnedSource,
  mergeFlowLenses,
  removeInlineLensFromFlow,
  replaceLensOnNodeInFlow,
  upsertInlineLensInFlow,
  type ResolvedLens,
} from "../utils/lensHelpers.js";
import { EdgeInspector } from "./EdgeInspector.js";
import { FlowCanvas } from "./FlowCanvas.js";
import { LensEditorModal } from "./LensEditorModal.js";
import { LensTrayPopover } from "./LensTrayPopover.js";
import { NodeInspector } from "./NodeInspector.js";
import { NodeLensPicker } from "./NodeLensPicker.js";
import { RunCanvasOverlay } from "./RunCanvasOverlay.js";
import { RunLaunchModal } from "./RunLaunchModal.js";
import { ScriptEditorPane } from "./ScriptEditorPane.js";
import { StudioHud, type StudioViewMode } from "./StudioHud.js";

interface LensModalState {
  lens: ResolvedLens | null;
  nodeId?: string;
}

interface FlowStudioProps {
  flows: Flow[];
  lenses: Lens[];
  providers: ProviderInfo[];
  activeWorkspaceId?: string;
  defaultCwd: string;
  defaultCodingProvider: string;
  defaultDecisionProvider: string;
  requestedFlowId: string | null;
  onClearRequestedFlow: () => void;
  activeRun: {
    runId: string;
    state: RunState | null;
    events: RunEvent[];
    flow?: Flow;
    rawScript?: string;
  } | null;
  onExitRunMode: () => void;
  onLaunch: (payload: {
    flowRef?: string;
    script?: string;
    cwd?: string;
    input: Record<string, unknown>;
    extraLenses: string[];
    inject?: string;
    codingProvider?: string;
    decisionProvider?: string;
  }) => Promise<void>;
  onGateDecision: (decision: GateDecision) => Promise<void>;
  onForkFromStep: (stepId: string) => Promise<void>;
  onSaveFlow: (payload: { script: string; existingUserFlowId?: string }) => Promise<Flow>;
  onDeleteFlow: (id: string) => Promise<void>;
  onSaveLens: (lens: Omit<Lens, "source" | "filePath">, isUpdate: boolean) => Promise<void>;
  onDeleteLens: (id: string) => Promise<void>;
  onOpenGallery: () => void;
}

export function FlowStudio(props: FlowStudioProps) {
  const { m, flowTitle, stepTitle } = useI18n();
  const initialFlow = props.flows[0] ?? createNewFlowTemplate([]);
  const [selectedFlowId, setSelectedFlowId] = useState(initialFlow.id);
  const [workingFlow, setWorkingFlow] = useState<Flow>(initialFlow);
  const [scriptText, setScriptText] = useState(
    () => initialFlow.rawScript ?? formatFlowScript(initialFlow)
  );
  const [parseError, setParseError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const [viewMode, setViewMode] = useState<StudioViewMode>("canvas");
  const [direction, setDirection] = useState<LayoutDirection>("TB");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  const [showFlowMenu, setShowFlowMenu] = useState(false);
  const [showLensTray, setShowLensTray] = useState(false);
  const [showLaunchModal, setShowLaunchModal] = useState(false);
  const [lensPickerNodeId, setLensPickerNodeId] = useState<string | null>(null);
  const [lensModal, setLensModal] = useState<LensModalState | null>(null);

  const [task, setTask] = useState("实现并验证一个边界清晰的核心模块");
  const [cwd, setCwd] = useState(props.defaultCwd);
  const [codingProvider, setCodingProvider] = useState(props.defaultCodingProvider || "mock");
  const [decisionProvider, setDecisionProvider] = useState(props.defaultDecisionProvider || "mock");
  const [globalInject, setGlobalInject] = useState("");
  const [launching, setLaunching] = useState(false);
  const [savingFlow, setSavingFlow] = useState(false);

  const isRunMode = Boolean(props.activeRun);
  const runState = props.activeRun?.state ?? null;
  const resolvedRunFlow = useMemo(() => {
    if (!props.activeRun) return undefined;
    if (props.activeRun.flow) return props.activeRun.flow;
    if (runState) return props.flows.find((f) => f.id === runState.flowId);
    return undefined;
  }, [props.activeRun, runState, props.flows]);

  const mergedLenses = useMemo(
    () => mergeFlowLenses(props.lenses, isRunMode ? resolvedRunFlow : workingFlow),
    [props.lenses, isRunMode, resolvedRunFlow, workingFlow]
  );

  const loadFlowIntoEditor = (flow: Flow) => {
    setSelectedFlowId(flow.id);
    setWorkingFlow(flow);
    setScriptText(flow.rawScript ?? formatFlowScript(flow));
    setParseError(null);
    setDirty(false);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
  };

  useEffect(() => {
    if (!props.requestedFlowId) return;
    const match = props.flows.find((f) => f.id === props.requestedFlowId);
    if (match) loadFlowIntoEditor(match);
    props.onClearRequestedFlow();
  }, [props.requestedFlowId, props.flows, props.onClearRequestedFlow]);

  useEffect(() => {
    if (isRunMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (lensModal || lensPickerNodeId || showLaunchModal) return;
      if (showFlowMenu) setShowFlowMenu(false);
      else if (showLensTray) setShowLensTray(false);
      else {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isRunMode, lensModal, lensPickerNodeId, showLaunchModal, showFlowMenu, showLensTray]);

  if (isRunMode && props.activeRun) {
    return (
      <RunCanvasOverlay
        runId={props.activeRun.runId}
        state={props.activeRun.state}
        events={props.activeRun.events}
        flow={resolvedRunFlow}
        rawScript={props.activeRun.rawScript}
        libraryLenses={props.lenses}
        mergedLenses={mergedLenses}
        direction={direction}
        onDirectionChange={setDirection}
        onExitRunMode={props.onExitRunMode}
        onOpenFlowInEditor={(flow) => {
          loadFlowIntoEditor(flow);
          props.onExitRunMode();
        }}
        onGateDecision={props.onGateDecision}
        onForkFromStep={props.onForkFromStep}
      />
    );
  }

  const savedMatch = props.flows.find((f) => f.id === selectedFlowId);
  const selectedNode = workingFlow.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const selectedEdge = workingFlow.edges.find((e) => e.id === selectedEdgeId) ?? null;
  const pickerNode = workingFlow.nodes.find((n) => n.id === lensPickerNodeId) ?? null;

  const applyCanvasChange = (nextFlow: Flow) => {
    setWorkingFlow(nextFlow);
    setScriptText(formatFlowScript(nextFlow));
    setParseError(null);
    setDirty(true);
  };

  const handleScriptChange = (nextText: string) => {
    setScriptText(nextText);
    setDirty(true);
    try {
      const parsed = parseFlowScript(nextText);
      const validation = validateFlowGraph(parsed, props.lenses);
      if (!validation.ok) {
        setParseError(validation.errors.join("; "));
        return;
      }
      setWorkingFlow(parsed);
      setParseError(null);
    } catch (err) {
      setParseError(
        err instanceof FlowScriptSyntaxError || err instanceof Error ? err.message : String(err)
      );
    }
  };

  const handleNewFlow = () => {
    const template = createNewFlowTemplate(props.flows.map((f) => f.id));
    setSelectedFlowId(template.id);
    setWorkingFlow(template);
    setScriptText(formatFlowScript(template));
    setParseError(null);
    setDirty(true);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
  };

  const handleSaveFlow = async () => {
    if (parseError) return;
    setSavingFlow(true);
    try {
      const isUpdatingUser = isUserOwnedSource(savedMatch?.source) && savedMatch?.id === workingFlow.id;
      const saved = await props.onSaveFlow({
        script: scriptText,
        existingUserFlowId: isUpdatingUser ? savedMatch!.id : undefined,
      });
      loadFlowIntoEditor(saved);
    } finally {
      setSavingFlow(false);
    }
  };

  const handleDeleteFlow = async () => {
    if (!savedMatch || !isUserOwnedSource(savedMatch.source)) return;
    await props.onDeleteFlow(savedMatch.id);
    const remaining = props.flows.filter((f) => f.id !== savedMatch.id);
    if (remaining[0]) loadFlowIntoEditor(remaining[0]);
    else handleNewFlow();
  };

  const handleLaunch = async () => {
    setLaunching(true);
    try {
      await props.onLaunch({
        script: scriptText,
        cwd: cwd.trim() || undefined,
        input: { task: task.trim() },
        extraLenses: [],
        inject: globalInject.trim() || undefined,
        codingProvider,
        decisionProvider,
      });
      setShowLaunchModal(false);
    } finally {
      setLaunching(false);
    }
  };

  const handleSaveInlineLens = (inlineLens: InlineLens, replaceOldId?: string) => {
    let next = upsertInlineLensInFlow(workingFlow, inlineLens);
    if (lensModal?.nodeId) {
      next = replaceOldId
        ? replaceLensOnNodeInFlow(next, lensModal.nodeId, replaceOldId, inlineLens.id)
        : attachLensToNode(next, lensModal.nodeId, inlineLens.id);
    }
    applyCanvasChange(next);
  };

  const handleSaveLibraryLensFromCanvas = async (
    lens: Omit<Lens, "source" | "filePath">,
    isUpdate: boolean
  ) => {
    await props.onSaveLens(lens, isUpdate);
    if (lensModal?.nodeId && !lensModal.lens) {
      applyCanvasChange(attachLensToNode(workingFlow, lensModal.nodeId, lens.id));
    }
  };

  const handleInspectLens = (nodeId: string, lensId: string) => {
    const found = mergedLenses.find((l) => l.id === lensId);
    if (found) setLensModal({ lens: found, nodeId });
  };

  return (
    <div className="sf-canvas-workspace">
      <StudioHud
        flows={props.flows}
        workingFlow={workingFlow}
        selectedFlowId={selectedFlowId}
        canDeleteCurrent={isUserOwnedSource(savedMatch?.source)}
        dirty={dirty}
        parseError={parseError}
        savingFlow={savingFlow}
        viewMode={viewMode}
        lensCount={mergedLenses.length}
        showFlowMenu={showFlowMenu}
        showLensTray={showLensTray}
        onToggleFlowMenu={() => setShowFlowMenu((v) => !v)}
        onCloseFlowMenu={() => setShowFlowMenu(false)}
        onSelectFlow={loadFlowIntoEditor}
        onNewFlow={handleNewFlow}
        onSaveFlow={() => void handleSaveFlow()}
        onDeleteFlow={() => void handleDeleteFlow()}
        onChangeViewMode={setViewMode}
        onToggleLensTray={() => {
          setShowLensTray((v) => !v);
          setSelectedNodeId(null);
          setSelectedEdgeId(null);
        }}
        onOpenLaunch={() => setShowLaunchModal(true)}
      />

      {(viewMode === "canvas" || viewMode === "split") && (
        <div className={`sf-canvas-stage ${viewMode === "split" ? "split-mode" : ""}`}>
          <FlowCanvas
            flow={workingFlow}
            lenses={mergedLenses}
            editable
            selectedNodeId={selectedNodeId}
            selectedEdgeId={selectedEdgeId}
            defaultCodingProvider={codingProvider}
            defaultDecisionProvider={decisionProvider}
            direction={direction}
            onDirectionChange={setDirection}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              if (id) {
                setShowLensTray(false);
                setShowFlowMenu(false);
              }
            }}
            onSelectEdge={(id) => {
              setSelectedEdgeId(id);
              if (id) {
                setShowLensTray(false);
                setShowFlowMenu(false);
              }
            }}
            onChangeFlow={applyCanvasChange}
            onAttachLens={(nodeId, lensId) => {
              applyCanvasChange(attachLensToNode(workingFlow, nodeId, lensId));
            }}
            onRemoveLens={(nodeId, lensId) => {
              applyCanvasChange(removeLensFromNode(workingFlow, nodeId, lensId));
            }}
            onOpenLensPicker={(nodeId) => setLensPickerNodeId(nodeId)}
            onInspectLens={handleInspectLens}
          />

          {selectedNode && viewMode === "canvas" && (
            <NodeInspector
              flow={workingFlow}
              node={selectedNode}
              lenses={mergedLenses}
              providers={props.providers}
              onClose={() => setSelectedNodeId(null)}
              onUpdateNode={(nodeId, patch) =>
                applyCanvasChange(updateNodeInFlow(workingFlow, nodeId, patch))
              }
              onDeleteNode={(nodeId) => {
                applyCanvasChange(deleteNodeFromFlow(workingFlow, nodeId));
                setSelectedNodeId(null);
              }}
              onInspectLens={handleInspectLens}
              onCreateLensForNode={(nodeId) => setLensModal({ lens: null, nodeId })}
            />
          )}

          {selectedEdge && viewMode === "canvas" && (
            <EdgeInspector
              edge={selectedEdge}
              onClose={() => setSelectedEdgeId(null)}
              onUpdateEdge={(edgeId: string, patch: Partial<FlowEdge>) =>
                applyCanvasChange(updateEdgeInFlow(workingFlow, edgeId, patch))
              }
              onDeleteEdge={(edgeId: string) => {
                applyCanvasChange(deleteEdgeFromFlow(workingFlow, edgeId));
                setSelectedEdgeId(null);
              }}
            />
          )}

          {showLensTray && viewMode === "canvas" && (
            <LensTrayPopover
              lenses={mergedLenses}
              onClose={() => setShowLensTray(false)}
              onEditLens={(lens) => setLensModal({ lens })}
              onCreateLens={() => setLensModal({ lens: null })}
              onOpenGallery={props.onOpenGallery}
            />
          )}
        </div>
      )}

      {(viewMode === "split" || viewMode === "script") && (
        <div
          className={viewMode === "script" ? "sf-script-full" : "sf-script-drawer"}
          style={{ paddingTop: 56 }}
        >
          <ScriptEditorPane
            script={scriptText}
            parseError={parseError}
            canAutoGroup={hasAutoGroupCandidates(workingFlow)}
            hasGroups={(workingFlow.groups?.length ?? 0) > 0}
            onChangeScript={handleScriptChange}
            onFormat={() => {
              if (!parseError) setScriptText(formatFlowScript(workingFlow));
            }}
            onFormatGroup={() => {
              if (!parseError) applyCanvasChange(autoGroupFlow(workingFlow));
            }}
            onFormatUngroup={() => {
              if (!parseError) applyCanvasChange(ungroupFlow(workingFlow));
            }}
            onExportPortable={async () => {
              const res = await exportFlowScript(
                { script: scriptText, bundleLenses: true },
                props.activeWorkspaceId
              );
              return res.script;
            }}
          />
        </div>
      )}

      {pickerNode && (
        <NodeLensPicker
          node={pickerNode}
          lenses={mergedLenses}
          onClose={() => setLensPickerNodeId(null)}
          onToggleLens={(lensId) => {
            const cur = pickerNode.lenses ?? [];
            applyCanvasChange(
              cur.includes(lensId)
                ? removeLensFromNode(workingFlow, pickerNode.id, lensId)
                : attachLensToNode(workingFlow, pickerNode.id, lensId)
            );
          }}
          onEditLens={(lens) => {
            setLensPickerNodeId(null);
            setLensModal({ lens, nodeId: pickerNode.id });
          }}
          onCreateLens={() => {
            const nid = pickerNode.id;
            setLensPickerNodeId(null);
            setLensModal({ lens: null, nodeId: nid });
          }}
        />
      )}

      {lensModal && (
        <LensEditorModal
          lens={lensModal.lens}
          existingIds={mergedLenses.map((l) => l.id)}
          allowInline
          replaceContextNodeName={
            lensModal.nodeId
              ? stepTitle(
                  lensModal.nodeId,
                  workingFlow.nodes.find((n) => n.id === lensModal.nodeId)?.name
                )
              : undefined
          }
          onClose={() => setLensModal(null)}
          onSaveLibrary={handleSaveLibraryLensFromCanvas}
          onSaveInline={handleSaveInlineLens}
          onReplaceLibraryFork={(oldId, newId) => {
            if (lensModal.nodeId) {
              applyCanvasChange(replaceLensOnNodeInFlow(workingFlow, lensModal.nodeId, oldId, newId));
            }
          }}
          onDeleteLibrary={props.onDeleteLens}
          onDeleteInline={(id) => applyCanvasChange(removeInlineLensFromFlow(workingFlow, id))}
        />
      )}

      {showLaunchModal && (
        <RunLaunchModal
          flowName={flowTitle(workingFlow.id, workingFlow.name)}
          task={task}
          cwd={cwd}
          codingProvider={codingProvider}
          decisionProvider={decisionProvider}
          globalInject={globalInject}
          providers={props.providers}
          parseError={parseError}
          busy={launching}
          onChangeTask={setTask}
          onChangeCwd={setCwd}
          onChangeCodingProvider={setCodingProvider}
          onChangeDecisionProvider={setDecisionProvider}
          onChangeGlobalInject={setGlobalInject}
          onClose={() => setShowLaunchModal(false)}
          onSubmit={handleLaunch}
        />
      )}
    </div>
  );
}
