import type { FlowNodeKind } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import type { ContextEdgeMode } from "../utils/canvasEdges.js";
import type { LayoutDirection } from "../utils/graphLayout.js";

interface CanvasHudProps {
  editable: boolean;
  canAutoGroup: boolean;
  hasGroups: boolean;
  direction: LayoutDirection;
  contextMode: ContextEdgeMode;
  showMinimap: boolean;
  onAddNode: (kind: FlowNodeKind) => void;
  onAutoGroup: () => void;
  onUngroupAll: () => void;
  onDirectionChange: (dir: LayoutDirection) => void;
  onContextModeChange: (mode: ContextEdgeMode) => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onToggleMinimap: () => void;
}

const CONTEXT_MODES: ContextEdgeMode[] = ["focus", "all", "off"];

export function CanvasHud(props: CanvasHudProps) {
  const { m } = useI18n();

  const contextModeLabel = (mode: ContextEdgeMode): string => {
    if (mode === "focus") return m.canvas.contextModeFocus;
    if (mode === "all") return m.canvas.contextModeAll;
    return m.canvas.contextModeOff;
  };

  return (
    <div className="sf-hud-island sf-hud-bottom-center">
      {props.editable && (
        <>
          {(["agent", "synthesize", "gate", "check"] as FlowNodeKind[]).map((kind) => (
            <button
              key={kind}
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => props.onAddNode(kind)}
            >
              <span className={`sf-kind-dot kind-${kind}`} />+ {m.nodeType[kind]}
            </button>
          ))}
          <div className="sf-hud-divider" />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={props.onAutoGroup}
            disabled={!props.canAutoGroup}
            title={m.canvas.autoGroup}
          >
            ⧉ {m.canvas.autoGroup}
          </button>
          {props.hasGroups && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={props.onUngroupAll}
              title={m.canvas.ungroupAll}
            >
              ⊟ {m.canvas.ungroupAll}
            </button>
          )}
          <div className="sf-hud-divider" />
        </>
      )}

      <div
        className="sf-context-mode-group"
        role="group"
        aria-label={m.canvas.contextEdges}
        title={m.canvas.contextEdges}
      >
        <span className="sf-context-mode-tag">~&gt;</span>
        {CONTEXT_MODES.map((mode) => (
          <button
            key={mode}
            type="button"
            data-context-mode={mode}
            className={`sf-context-mode-btn${props.contextMode === mode ? " active" : ""}`}
            onClick={() => props.onContextModeChange(mode)}
          >
            {contextModeLabel(mode)}
          </button>
        ))}
      </div>

      <div className="sf-hud-divider" />
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        data-testid="direction-toggle"
        onClick={() => props.onDirectionChange(props.direction === "TB" ? "LR" : "TB")}
      >
        {props.direction === "TB" ? "↕ TB" : "↔ LR"}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={props.onAutoLayout}>
        ⊞ {m.canvas.autoLayout}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={props.onFitView}>
        ⤢ {m.canvas.fitView}
      </button>
      <button
        type="button"
        className={`btn btn-ghost btn-sm ${props.showMinimap ? "active" : ""}`}
        onClick={props.onToggleMinimap}
      >
        {m.canvas.toggleMinimap}
      </button>
    </div>
  );
}
