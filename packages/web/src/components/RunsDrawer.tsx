import { useEffect, useState } from "react";
import type { WorkspaceRecord } from "@simpleflow/core/contracts";
import type { AggregatedRunState } from "../api/client.js";
import { useI18n } from "../i18n/index.js";

type RunFilter = "all" | "waiting" | "running" | "done";

interface RunsDrawerProps {
  runs: AggregatedRunState[];
  workspaces: WorkspaceRecord[];
  activeWorkspaceId: string | null;
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onNewRun: () => void;
  onClose: () => void;
}

export function RunsDrawer({
  runs,
  workspaces,
  activeWorkspaceId,
  activeRunId,
  onSelectRun,
  onNewRun,
  onClose,
}: RunsDrawerProps) {
  const { m, flowTitle } = useI18n();
  const [filter, setFilter] = useState<RunFilter>("all");
  const [workspaceScope, setWorkspaceScope] = useState<"all" | "current">("all");
  const wsNameById = new Map(workspaces.map((w) => [w.id, w.name]));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const visible = runs.filter((r) => {
    if (workspaceScope === "current" && activeWorkspaceId && r.workspaceId && r.workspaceId !== activeWorkspaceId) {
      return false;
    }
    if (filter === "waiting") return r.status === "WAITING_HUMAN";
    if (filter === "running") return r.status === "RUNNING" || r.status === "PENDING";
    if (filter === "done") {
      return r.status === "COMPLETED" || r.status === "FAILED" || r.status === "ABORTED";
    }
    return true;
  });

  return (
    <div className="sf-drawer-backdrop" onMouseDown={onClose}>
      <aside className="sf-drawer-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sf-modal-head">
          <strong style={{ fontSize: "0.94rem" }}>
            {m.run.drawerTitle} ({runs.length})
          </strong>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onNewRun();
                onClose();
              }}
            >
              + {m.brand.newRun}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 8 }}>
          {workspaces.length > 1 && (
            <div className="sf-segmented" style={{ width: "100%" }}>
              <button
                type="button"
                className={`sf-seg-btn ${workspaceScope === "all" ? "active" : ""}`}
                style={{ flex: 1 }}
                onClick={() => setWorkspaceScope("all")}
              >
                All Workspaces
              </button>
              <button
                type="button"
                className={`sf-seg-btn ${workspaceScope === "current" ? "active" : ""}`}
                style={{ flex: 1 }}
                onClick={() => setWorkspaceScope("current")}
              >
                Current Repo
              </button>
            </div>
          )}
          <div className="sf-segmented" style={{ width: "100%" }}>
            {(["all", "waiting", "running", "done"] as RunFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                className={`sf-seg-btn ${filter === key ? "active" : ""}`}
                style={{ flex: 1 }}
                onClick={() => setFilter(key)}
              >
                {key === "all"
                  ? m.run.filterAll
                  : key === "waiting"
                    ? m.run.filterWaiting
                    : key === "running"
                      ? m.run.filterRunning
                      : m.run.filterDone}
              </button>
            ))}
          </div>
        </div>

        <div className="sf-floating-card-body" style={{ gap: 8 }}>
          {visible.length === 0 ? (
            <div style={{ textAlign: "center", padding: "36px 12px" }}>
              <strong style={{ fontSize: "0.86rem" }}>{m.run.noRunTitle}</strong>
              <div className="muted-text" style={{ marginTop: 6 }}>
                {m.run.noRunDesc}
              </div>
            </div>
          ) : (
            visible.map((r) => (
              <div
                key={r.runId}
                className={`run-item ${activeRunId === r.runId ? "active" : ""}`}
                onClick={() => {
                  onSelectRun(r.runId);
                  onClose();
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <strong style={{ fontSize: "0.83rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {flowTitle(r.flowId, r.flowName)}
                  </strong>
                  <span className={`badge badge-${r.status}`}>{m.status[r.status]}</span>
                </div>
                <div className="mono muted-text" style={{ fontSize: "0.72rem", display: "flex", justifyContent: "space-between", gap: 6 }}>
                  <span>{r.runId}</span>
                  {r.workspaceId && wsNameById.get(r.workspaceId) && (
                    <span className="badge" style={{ fontSize: "0.64rem" }}>
                      {wsNameById.get(r.workspaceId)}
                    </span>
                  )}
                </div>
                {r.forkedFrom && (
                  <div>
                    <span className="badge badge-fork" style={{ fontSize: "0.66rem" }}>
                      ⑂ {m.run.forkedFrom} {r.forkedFrom.stepId}
                    </span>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
