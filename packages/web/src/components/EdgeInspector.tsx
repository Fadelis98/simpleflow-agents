import type { FlowEdge, FlowEdgeKind } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";

interface EdgeInspectorProps {
  edge: FlowEdge;
  onClose: () => void;
  onUpdateEdge: (edgeId: string, patch: Partial<FlowEdge>) => void;
  onDeleteEdge: (edgeId: string) => void;
}

export function EdgeInspector({ edge, onClose, onUpdateEdge, onDeleteEdge }: EdgeInspectorProps) {
  const { m } = useI18n();
  const gateNodeId = edge.from;
  const isContext = edge.kind === "context";

  const presets: Array<{ label: string; when?: string }> = [
    { label: m.edgeInspector.clearCondition, when: undefined },
    { label: m.gateAction.approve, when: `steps.${gateNodeId}.action == 'approve'` },
    { label: m.gateAction.revise_resume, when: `steps.${gateNodeId}.action == 'revise_resume'` },
    { label: m.gateAction.revise_fresh, when: `steps.${gateNodeId}.action == 'revise_fresh'` },
    { label: m.gateAction.re_review, when: `steps.${gateNodeId}.action == 're_review'` },
  ];

  return (
    <aside className="sf-floating-card compact" aria-label="Edge Editor">
      <div className="sf-floating-card-head">
        <div>
          <strong style={{ fontSize: "0.9rem" }}>
            {edge.from} {isContext ? "~>" : "→"} {edge.to}
          </strong>
          <div className="mono muted-text" style={{ fontSize: "0.71rem" }}>
            {m.edgeInspector.tabTitle}
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="sf-floating-card-body">
        <label>
          Edge Type
          <select
            value={edge.kind ?? "control"}
            onChange={(e) => {
              const nextKind = e.target.value as FlowEdgeKind;
              onUpdateEdge(edge.id, {
                kind: nextKind,
                ...(nextKind === "context" ? { when: undefined, max: undefined } : {}),
              });
            }}
          >
            <option value="control">Control Flow (-&gt; triggers execution)</option>
            <option value="context">Context Dependency (~&gt; read-only input)</option>
          </select>
        </label>

        <label>
          {m.edgeInspector.labelField}
          <input
            value={edge.label ?? ""}
            onChange={(e) => onUpdateEdge(edge.id, { label: e.target.value || undefined })}
            placeholder={m.edgeInspector.labelPlaceholder}
          />
        </label>

        {!isContext && (
          <>
            <label>
              {m.edgeInspector.whenField}
              <input
                className="mono"
                value={edge.when ?? ""}
                onChange={(e) => onUpdateEdge(edge.id, { when: e.target.value || undefined })}
                placeholder={`steps.${gateNodeId}.action == 'revise_resume'`}
              />
            </label>

            <div>
              <div style={{ fontSize: "0.74rem", color: "var(--muted)", marginBottom: 6 }}>
                {m.edgeInspector.quickPresets}
              </div>
              <div className="chip-row">
                {presets.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={`chip ${edge.when === p.when ? "selected" : ""}`}
                    onClick={() => onUpdateEdge(edge.id, { when: p.when })}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <label>
              {m.edgeInspector.maxField}
              <input
                type="number"
                min={1}
                max={50}
                value={edge.max ?? ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    onUpdateEdge(edge.id, { max: undefined });
                    return;
                  }
                  const parsed = Number(raw);
                  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 50) {
                    onUpdateEdge(edge.id, { max: parsed });
                  }
                }}
                placeholder={m.edgeInspector.maxPlaceholder}
              />
            </label>
          </>
        )}
      </div>

      <div className="sf-floating-card-foot">
        <button
          type="button"
          className="btn btn-danger btn-sm"
          onClick={() => onDeleteEdge(edge.id)}
        >
          {m.canvas.deleteEdge}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
          {m.studio.close}
        </button>
      </div>
    </aside>
  );
}
