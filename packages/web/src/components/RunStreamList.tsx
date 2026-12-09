import { useMemo, useState } from "react";
import {
  normalizeRunEventsForStep,
  type Flow,
  type RunEvent,
  type RunState,
  type StepRecord,
  type StepStreamProjection,
} from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { NormalizedStreamView } from "./NormalizedStreamView.js";

interface RunStreamListProps {
  state: RunState | null;
  events: RunEvent[];
  flow?: Flow;
  onOpenGate: () => void;
  onForkFromStep: (stepId: string) => Promise<void>;
}

interface StreamCardItem {
  id: string;
  name?: string;
  kind: string;
  rec?: StepRecord;
  isRunning: boolean;
  visitCount?: number;
  liveText: string;
  projection: StepStreamProjection;
}

export function RunStreamList({
  state,
  events,
  flow,
  onOpenGate,
  onForkFromStep,
}: RunStreamListProps) {
  const { m, stepTitle } = useI18n();
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const liveChunksByStep = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const evt of events) {
      if (evt.type === "step.stream") {
        const list = map.get(evt.stepId) ?? [];
        list.push(evt.chunk);
        map.set(evt.stepId, list);
      }
    }
    return map;
  }, [events]);

  const items: StreamCardItem[] = useMemo(() => {
    if (!state) return [];
    const flowNodeMap = new Map((flow?.nodes ?? []).map((n) => [n.id, n]));
    const runningSet = new Set(
      (state.status === "RUNNING" && state.currentStep ? state.currentStep.split(",") : []).filter(
        Boolean
      )
    );

    const orderedIds: string[] = [];
    const seen = new Set<string>();
    const pushId = (id: string) => {
      if (!seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    };

    for (const id of state.cursor?.executionOrder ?? []) pushId(id);
    for (const id of runningSet) pushId(id);
    for (const id of Object.keys(state.steps)) pushId(id);
    for (const node of flow?.nodes ?? []) pushId(node.id);

    return orderedIds.map((id) => {
      const rec = state.steps[id];
      const flowNode = flowNodeMap.get(id);
      const isRunning =
        runningSet.has(id) &&
        (!rec?.completedAt || (state.cursor?.nodeVisitCounts?.[id] ?? 1) > (rec.iteration ?? 1));
      const chunks = liveChunksByStep.get(id);
      const liveText = rec?.outputText || (chunks ? chunks.join("") : "");
      const projection = normalizeRunEventsForStep(events, id);
      return {
        id,
        name: flowNode?.name,
        kind: flowNode?.kind ?? rec?.type ?? "agent",
        rec,
        isRunning,
        visitCount: state.cursor?.nodeVisitCounts?.[id],
        liveText,
        projection,
      };
    });
  }, [state, flow, liveChunksByStep, events]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!state) {
    return (
      <div className="sf-page-scroll" style={{ paddingTop: 72 }}>
        <div className="sf-page-container narrow">
          <div className="card muted-text">{m.run.streamWaiting}</div>
        </div>
      </div>
    );
  }

  const taskText = typeof state.input?.task === "string" ? state.input.task : "";
  const recordedCount = Object.keys(state.steps).length;

  return (
    <div className="sf-page-scroll" style={{ paddingTop: 72 }}>
      <div className="sf-page-container narrow" style={{ gap: 14 }}>
        <div className="sf-stream-summary">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div className="mono muted-text" style={{ fontSize: "0.75rem" }}>
              {state.runId} · {state.cwd}
            </div>
            <span className="muted-text" style={{ fontSize: "0.76rem" }}>
              {m.run.streamStepCount
                .replace("{done}", String(recordedCount))
                .replace("{total}", String(items.length))}
            </span>
          </div>
          {taskText && (
            <div style={{ fontSize: "0.88rem", color: "var(--text)", fontWeight: 500 }}>
              {taskText}
            </div>
          )}
          {state.error && <div className="error-banner">{state.error}</div>}
        </div>

        <div className="sf-stream-timeline">
          {items.map((item, idx) => {
            const status = item.isRunning ? "RUNNING" : (item.rec?.status ?? "PENDING");
            const collapsed = collapsedIds.has(item.id);
            const hasBody = Boolean(item.liveText || item.rec?.error);
            const isWaitingGate =
              status === "WAITING_HUMAN" && state.pendingGate?.stepId === item.id;

            return (
              <article
                key={item.id}
                className={`sf-stream-card status-${status}`}
              >
                <div className="sf-stream-card-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                    <span className="sf-stream-index">{idx + 1}</span>
                    <span className={`sf-kind-dot kind-${item.kind}`} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "0.9rem" }}>{stepTitle(item.id, item.name)}</strong>
                        <span className="mono muted-text" style={{ fontSize: "0.72rem" }}>
                          {item.id}
                        </span>
                        <span className={`badge badge-${status}`}>{m.status[status]}</span>
                      </div>
                      <div className="sf-node-meta" style={{ marginTop: 4 }}>
                        {item.rec?.provider && <span className="sf-node-tag">{item.rec.provider}</span>}
                        {item.rec?.sessionMode && (
                          <span className="sf-node-tag">{m.sessionMode[item.rec.sessionMode]}</span>
                        )}
                        {item.visitCount !== undefined && item.visitCount > 1 && (
                          <span className="sf-node-tag">×{item.visitCount}</span>
                        )}
                        {(item.kind === "check" || item.rec?.ok !== undefined) && item.rec?.ok !== undefined && (
                          <span
                            className={`badge ${item.rec.ok ? "badge-PASS" : "badge-FAILED"}`}
                            style={{ fontSize: "0.66rem" }}
                          >
                            {item.rec.ok ? m.run.checkPass : m.run.checkFail}
                            {item.rec.exitCode !== undefined ? ` (${m.run.exitCode} ${item.rec.exitCode})` : ""}
                          </span>
                        )}
                        {item.rec?.durationMs !== undefined && (
                          <span className="sf-node-tag">
                            {(item.rec.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {isWaitingGate && (
                      <button type="button" className="btn btn-warn btn-sm" onClick={onOpenGate}>
                        ⚑ {m.run.reviewGateBtn}
                      </button>
                    )}
                    {item.rec?.status === "COMPLETED" && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void onForkFromStep(item.id)}
                      >
                        ⑂ {m.run.forkBtn}
                      </button>
                    )}
                    {hasBody && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => toggleCollapse(item.id)}
                      >
                        {collapsed ? m.run.expandOutput : m.run.collapseOutput}
                      </button>
                    )}
                  </div>
                </div>

                {!collapsed && item.rec?.error && (
                  <div className="error-banner">{item.rec.error}</div>
                )}

                {!collapsed && (item.isRunning || item.projection.entries.length > 0) && !item.rec?.outputText ? (
                  <NormalizedStreamView
                    entries={item.projection.entries}
                    rawLines={item.projection.rawLines}
                    isRunning={item.isRunning}
                    emptyText={m.run.streamWaiting}
                    maxHeight={320}
                  />
                ) : !collapsed && item.liveText ? (
                  <div className="log-box" style={{ maxHeight: 320 }}>
                    {item.liveText}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
