import { useEffect, useMemo, useState } from "react";
import {
  normalizeRunEventsForStep,
  type RunEvent,
  type RunState,
  type StepRecord,
} from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { NormalizedStreamView } from "./NormalizedStreamView.js";

interface RunStepCardProps {
  stepId: string;
  state: RunState;
  events: RunEvent[];
  onClose: () => void;
  onForkFromStep: (stepId: string) => Promise<void>;
}

export function RunStepCard({ stepId, state, events, onClose, onForkFromStep }: RunStepCardProps) {
  const { m, stepTitle } = useI18n();
  const rec: StepRecord | undefined = state.steps[stepId];
  const runningIds = useMemo(
    () =>
      new Set(
        (state.status === "RUNNING" && state.currentStep ? state.currentStep.split(",") : []).filter(Boolean)
      ),
    [state.status, state.currentStep]
  );
  const isRunning = runningIds.has(stepId) && (!rec || rec.status === "RUNNING" || (state.cursor.nodeVisitCounts[stepId] ?? 1) > (rec.iteration ?? 1));

  const [selectedAttempt, setSelectedAttempt] = useState<number | undefined>(undefined);
  const [viewTab, setViewTab] = useState<"live" | "output">(isRunning ? "live" : "output");

  useEffect(() => {
    setSelectedAttempt(undefined);
    setViewTab(isRunning ? "live" : "output");
  }, [stepId, isRunning]);

  const projection = useMemo(
    () => normalizeRunEventsForStep(events, stepId, selectedAttempt),
    [events, stepId, selectedAttempt]
  );

  const effectiveStatus = isRunning ? "RUNNING" : rec?.status;

  return (
    <aside className="sf-floating-card" aria-label="Step Execution Details">
      <div className="sf-floating-card-head">
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong style={{ fontSize: "0.9rem" }}>{stepTitle(stepId)}</strong>
            {effectiveStatus && (
              <span className={`badge badge-${effectiveStatus}`}>{m.status[effectiveStatus]}</span>
            )}
          </div>
          <div className="mono muted-text" style={{ fontSize: "0.71rem" }}>
            {stepId}
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="sf-floating-card-body">
        {rec && (
          <div className="chip-row">
            {rec.provider && <span className="badge">{rec.provider}</span>}
            {rec.sessionMode && <span className="badge">{m.sessionMode[rec.sessionMode]}</span>}
            {rec.degradedFromFork && <span className="badge badge-fork">{m.run.degradedFork}</span>}
            {(rec.type === "check" || rec.ok !== undefined) && rec.ok !== undefined && (
              <span className={`badge ${rec.ok ? "badge-PASS" : "badge-FAILED"}`}>
                {rec.ok ? m.run.checkPass : m.run.checkFail}
                {rec.exitCode !== undefined ? ` (${m.run.exitCode} ${rec.exitCode})` : ""}
              </span>
            )}
            {rec.durationMs !== undefined && (
              <span className="badge">
                {m.run.duration}: {(rec.durationMs / 1000).toFixed(1)}s
              </span>
            )}
          </div>
        )}

        {rec?.sessionId && (
          <div className="mono muted-text" style={{ fontSize: "0.72rem", wordBreak: "break-all" }}>
            {m.run.sessionId}: {rec.sessionId}
          </div>
        )}

        {rec?.error && <div className="error-banner">{rec.error}</div>}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div className="sf-segmented" role="group" aria-label="Step output view">
            <button
              type="button"
              className={`sf-seg-btn ${viewTab === "live" ? "active" : ""}`}
              onClick={() => setViewTab("live")}
            >
              Trace ({projection.entries.length})
            </button>
            <button
              type="button"
              className={`sf-seg-btn ${viewTab === "output" ? "active" : ""}`}
              onClick={() => setViewTab("output")}
            >
              {m.run.outputTitle}
            </button>
          </div>
          {projection.attempts.length > 1 && (
            <select
              aria-label="Attempt"
              style={{ fontSize: "0.74rem", padding: "2px 6px" }}
              value={projection.activeAttempt}
              onChange={(e) => setSelectedAttempt(Number(e.target.value))}
            >
              {projection.attempts.map((a) => (
                <option key={a} value={a}>
                  iter #{a}
                </option>
              ))}
            </select>
          )}
        </div>

        {viewTab === "live" ? (
          <NormalizedStreamView
            entries={projection.entries}
            rawLines={projection.rawLines}
            isRunning={isRunning}
            emptyText={isRunning ? m.run.streamWaiting : m.run.noOutput}
            maxHeight="none"
          />
        ) : (
          <div className="log-box" style={{ flex: 1, maxHeight: "none" }}>
            {rec?.outputText || m.run.noOutput}
          </div>
        )}
      </div>

      <div className="sf-floating-card-foot">
        {rec?.status === "COMPLETED" ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void onForkFromStep(stepId)}
          >
            ⑂ {m.run.forkBtn}
          </button>
        ) : (
          <span />
        )}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
          {m.studio.close}
        </button>
      </div>
    </aside>
  );
}
