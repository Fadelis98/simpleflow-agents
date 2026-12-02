import { useEffect, useState } from "react";
import type {
  Flow,
  GateDecision,
  Lens,
  RunEvent,
  RunState,
} from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import type { LayoutDirection } from "../utils/graphLayout.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";
import { FlowCanvas } from "./FlowCanvas.js";
import { GateTriagePanel } from "./GateTriagePanel.js";
import { RunStepCard } from "./RunStepCard.js";
import { RunStreamList } from "./RunStreamList.js";
import { ScriptEditorPane } from "./ScriptEditorPane.js";

type RunViewMode = "graph" | "stream" | "script";

interface RunCanvasOverlayProps {
  runId: string;
  state: RunState | null;
  events: RunEvent[];
  flow?: Flow;
  rawScript?: string;
  libraryLenses: Lens[];
  mergedLenses: ResolvedLens[];
  direction: LayoutDirection;
  onDirectionChange: (dir: LayoutDirection) => void;
  onExitRunMode: () => void;
  onOpenFlowInEditor: (flow: Flow) => void;
  onGateDecision: (decision: GateDecision) => Promise<void>;
  onForkFromStep: (stepId: string) => Promise<void>;
}

export function RunCanvasOverlay({
  runId,
  state,
  events,
  flow,
  rawScript,
  libraryLenses,
  mergedLenses,
  direction,
  onDirectionChange,
  onExitRunMode,
  onOpenFlowInEditor,
  onGateDecision,
  onForkFromStep,
}: RunCanvasOverlayProps) {
  const { m, flowTitle, formatEvent } = useI18n();
  const [viewMode, setViewMode] = useState<RunViewMode>("graph");
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [showEvents, setShowEvents] = useState(false);
  const [gateMinimizedKey, setGateMinimizedKey] = useState<string | null>(null);

  useEffect(() => {
    setSelectedStep(null);
  }, [runId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedStep(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const effectiveScript = rawScript ?? state?.flowScript ?? flow?.rawScript ?? "";
  const gateKey = state?.pendingGate
    ? `${runId}-${state.pendingGate.stepId}-${state.pendingGate.iteration ?? 0}-${state.pendingGate.requestedAt}`
    : null;
  const showGateModal = Boolean(
    state?.status === "WAITING_HUMAN" && state.pendingGate && gateKey !== gateMinimizedKey
  );

  const effectiveView: RunViewMode =
    viewMode === "graph" && !flow && state ? "stream" : viewMode;

  return (
    <div className="sf-canvas-workspace">
      <div className="sf-canvas-stage">
        <div className="sf-hud-island sf-hud-top-left">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onExitRunMode}>
            ← {m.studio.backToEdit}
          </button>
          <div className="sf-hud-divider" />
          <strong
            style={{
              fontSize: "0.85rem",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {state ? flowTitle(state.flowId, state.flowName) : runId}
          </strong>
          {state && <span className={`badge badge-${state.status}`}>{m.status[state.status]}</span>}
          {state?.forkedFrom && <span className="badge badge-fork">⑂ {state.forkedFrom.stepId}</span>}
        </div>

        <div className="sf-hud-island sf-hud-top-center">
          <div className="sf-segmented" role="group" aria-label="Run view mode">
            <button
              type="button"
              className={`sf-seg-btn ${effectiveView === "graph" ? "active" : ""}`}
              disabled={!flow}
              onClick={() => setViewMode("graph")}
            >
              {m.run.viewModes.graph}
            </button>
            <button
              type="button"
              className={`sf-seg-btn ${effectiveView === "stream" ? "active" : ""}`}
              onClick={() => setViewMode("stream")}
            >
              {m.run.viewModes.stream}
            </button>
            {effectiveScript && (
              <button
                type="button"
                className={`sf-seg-btn ${effectiveView === "script" ? "active" : ""}`}
                onClick={() => setViewMode("script")}
              >
                {m.run.viewModes.script}
              </button>
            )}
          </div>
        </div>

        <div className="sf-hud-island sf-hud-top-right">
          {state?.status === "WAITING_HUMAN" && state.pendingGate && (
            <button
              type="button"
              className="btn btn-warn btn-sm"
              onClick={() => setGateMinimizedKey(null)}
            >
              ⚑ {m.run.reviewGateBtn}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-secondary btn-sm ${showEvents ? "active" : ""}`}
            onClick={() => setShowEvents((v) => !v)}
          >
            {m.run.eventsBtn} ({events.length})
          </button>
          {flow && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onOpenFlowInEditor(flow)}
            >
              {m.studio.openInEditor}
            </button>
          )}
        </div>

        {effectiveView === "script" && effectiveScript ? (
          <div className="sf-script-full">
            <ScriptEditorPane script={effectiveScript} parseError={null} readOnly />
          </div>
        ) : effectiveView === "stream" ? (
          <RunStreamList
            state={state}
            events={events}
            flow={flow}
            onOpenGate={() => setGateMinimizedKey(null)}
            onForkFromStep={onForkFromStep}
          />
        ) : flow ? (
          <FlowCanvas
            flow={flow}
            lenses={mergedLenses}
            editable={false}
            selectedNodeId={selectedStep}
            selectedEdgeId={null}
            runState={state}
            defaultCodingProvider={state?.codingProviderOverride}
            defaultDecisionProvider={state?.decisionProviderOverride}
            direction={direction}
            onDirectionChange={onDirectionChange}
            onSelectNode={setSelectedStep}
            onSelectEdge={() => {}}
          />
        ) : (
          <RunStreamList
            state={state}
            events={events}
            flow={flow}
            onOpenGate={() => setGateMinimizedKey(null)}
            onForkFromStep={onForkFromStep}
          />
        )}

        {effectiveView === "graph" && selectedStep && state && (
          <RunStepCard
            stepId={selectedStep}
            state={state}
            events={events}
            onClose={() => setSelectedStep(null)}
            onForkFromStep={onForkFromStep}
          />
        )}

        {showEvents && (
          <div className="sf-events-drawer">
            <div className="sf-floating-card-head" style={{ padding: "8px 14px" }}>
              <strong style={{ fontSize: "0.84rem" }}>
                {m.run.eventLogTitle} ({events.length})
              </strong>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowEvents(false)}>
                ✕
              </button>
            </div>
            <div className="log-box" style={{ flex: 1, border: "none", borderRadius: 0, maxHeight: "none" }}>
              {events.length === 0 ? m.run.noEvents : events.map(formatEvent).join("\n")}
            </div>
          </div>
        )}
      </div>

      {showGateModal && state?.pendingGate && gateKey && (
        <GateTriagePanel
          key={gateKey}
          pendingGate={state.pendingGate}
          lenses={libraryLenses}
          onMinimize={() => setGateMinimizedKey(gateKey)}
          onSubmitDecision={onGateDecision}
        />
      )}
    </div>
  );
}
