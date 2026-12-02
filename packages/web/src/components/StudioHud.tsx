import type { Flow } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { FlowSwitcherPopover } from "./FlowSwitcherPopover.js";

export type StudioViewMode = "canvas" | "split" | "script";

interface StudioHudProps {
  flows: Flow[];
  workingFlow: Flow;
  selectedFlowId: string;
  canDeleteCurrent: boolean;
  dirty: boolean;
  parseError: string | null;
  savingFlow: boolean;
  viewMode: StudioViewMode;
  lensCount: number;
  showFlowMenu: boolean;
  showLensTray: boolean;
  onToggleFlowMenu: () => void;
  onCloseFlowMenu: () => void;
  onSelectFlow: (flow: Flow) => void;
  onNewFlow: () => void;
  onSaveFlow: () => void;
  onDeleteFlow: () => void;
  onChangeViewMode: (mode: StudioViewMode) => void;
  onToggleLensTray: () => void;
  onOpenLaunch: () => void;
}

export function StudioHud(props: StudioHudProps) {
  const { m, flowTitle } = useI18n();

  return (
    <>
      <div className="sf-hud-island sf-hud-top-left">
        <button type="button" className="sf-flow-trigger" onClick={props.onToggleFlowMenu}>
          <span className="sf-flow-trigger-name">
            {flowTitle(props.workingFlow.id, props.workingFlow.name)}
          </span>
          {props.dirty && <span className="sf-unsaved-dot" title={m.studio.unsaved} />}
          <span className="muted-text" style={{ fontSize: "0.72rem" }}>
            ▾
          </span>
        </button>
        <div className="sf-hud-divider" />
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={props.savingFlow || Boolean(props.parseError)}
          onClick={props.onSaveFlow}
        >
          {props.savingFlow ? m.studio.savingFlow : m.studio.saveFlow}
        </button>
      </div>

      {props.showFlowMenu && (
        <FlowSwitcherPopover
          flows={props.flows}
          selectedFlowId={props.selectedFlowId}
          canDeleteCurrent={props.canDeleteCurrent}
          onSelectFlow={props.onSelectFlow}
          onNewFlow={props.onNewFlow}
          onDeleteCurrent={props.onDeleteFlow}
          onClose={props.onCloseFlowMenu}
        />
      )}

      <div className="sf-hud-island sf-hud-top-center">
        <div className="sf-segmented" role="group" aria-label="View mode">
          {(["canvas", "split", "script"] as StudioViewMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`sf-seg-btn ${props.viewMode === mode ? "active" : ""}`}
              onClick={() => props.onChangeViewMode(mode)}
            >
              {m.studio.viewModes[mode]}
            </button>
          ))}
        </div>
      </div>

      <div className="sf-hud-island sf-hud-top-right">
        <button
          type="button"
          className={`btn btn-secondary btn-sm ${props.showLensTray ? "active" : ""}`}
          onClick={props.onToggleLensTray}
        >
          ◎ {m.studio.lensesTrayBtn} ({props.lensCount})
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={Boolean(props.parseError)}
          onClick={props.onOpenLaunch}
        >
          ▶ {m.studio.startRun}
        </button>
      </div>
    </>
  );
}
