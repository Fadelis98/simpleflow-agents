import { useEffect, useState } from "react";
import type { Flow } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { isUserOwnedSource } from "../utils/lensHelpers.js";

interface FlowSwitcherPopoverProps {
  flows: Flow[];
  selectedFlowId: string;
  canDeleteCurrent: boolean;
  onSelectFlow: (flow: Flow) => void;
  onNewFlow: () => void;
  onDeleteCurrent: () => void;
  onClose: () => void;
}

export function FlowSwitcherPopover({
  flows,
  selectedFlowId,
  canDeleteCurrent,
  onSelectFlow,
  onNewFlow,
  onDeleteCurrent,
  onClose,
}: FlowSwitcherPopoverProps) {
  const { m, flowTitle } = useI18n();
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const visible = flows.filter((f) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      f.id.toLowerCase().includes(q) ||
      f.name.toLowerCase().includes(q) ||
      f.description.toLowerCase().includes(q)
    );
  });

  return (
    <div className="sf-popover-card sf-flow-popover">
      <div style={{ padding: "10px 10px 6px", borderBottom: "1px solid var(--border)" }}>
        <input
          autoFocus
          style={{ width: "100%" }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={m.studio.searchFlows}
        />
      </div>

      <div className="sf-flow-popover-list">
        {visible.map((flow) => (
          <button
            key={flow.id}
            type="button"
            className={`sf-flow-option ${flow.id === selectedFlowId ? "active" : ""}`}
            onClick={() => {
              onSelectFlow(flow);
              onClose();
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong style={{ fontSize: "0.84rem" }}>{flowTitle(flow.id, flow.name)}</strong>
              <span className="badge" style={{ fontSize: "0.66rem" }}>
                {isUserOwnedSource(flow.source)
                  ? flow.source === "global"
                    ? "Global"
                    : m.studio.userBadge
                  : m.studio.presetBadge}{" "}
                · {flow.nodes.length}N
              </span>
            </div>
            <div className="muted-text" style={{ fontSize: "0.73rem" }}>
              {flow.description || flow.id}
            </div>
          </button>
        ))}
      </div>

      <div className="sf-floating-card-foot">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            onNewFlow();
            onClose();
          }}
        >
          + {m.studio.newFlow}
        </button>
        {canDeleteCurrent && (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => {
              onDeleteCurrent();
              onClose();
            }}
          >
            {m.studio.deleteFlow}
          </button>
        )}
      </div>
    </div>
  );
}
