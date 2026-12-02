import { useState } from "react";
import type {
  GateAction,
  GateDecision,
  Lens,
  PendingGate,
  ReviewFinding,
} from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";

interface GateTriagePanelProps {
  pendingGate: PendingGate;
  lenses: Lens[];
  onMinimize: () => void;
  onSubmitDecision: (decision: GateDecision) => Promise<void>;
}

const ACTION_CLASSES: Record<string, string> = {
  approve: "btn btn-ok",
  revise_resume: "btn",
  revise_fresh: "btn btn-warn",
  re_review: "btn btn-secondary",
  abort: "btn btn-danger",
};

export function GateTriagePanel({
  pendingGate,
  lenses,
  onMinimize,
  onSubmitDecision,
}: GateTriagePanelProps) {
  const { m, stepTitle, lensName: formatLensName } = useI18n();
  const review = pendingGate.review;
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    (review?.actionable ?? []).map((f) => f.id)
  );
  const [humanNote, setHumanNote] = useState("");
  const [extraLenses, setExtraLenses] = useState<string[]>([]);
  const [saveAsLens, setSaveAsLens] = useState(false);
  const [lensId, setLensId] = useState("custom-gate-lens");
  const [lensName, setLensName] = useState("人工裁决经验透镜");
  const [lensTags, setLensTags] = useState("review, tradeoff");
  const [busy, setBusy] = useState(false);

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleLens = (id: string) => {
    setExtraLenses((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const saveBlockedByEmptyNote = saveAsLens && !humanNote.trim();

  const submitAction = async (action: GateAction) => {
    if (action !== "abort" && saveBlockedByEmptyNote) return;
    setBusy(true);
    try {
      const decision: GateDecision = {
        action,
        selectedItemIds: selectedIds,
        humanNote: humanNote.trim() || undefined,
        extraLenses: extraLenses.length > 0 ? extraLenses : undefined,
        saveNoteAsLens:
          saveAsLens && humanNote.trim()
            ? {
                id: lensId.trim(),
                name: lensName.trim(),
                tags: lensTags
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean),
              }
            : undefined,
      };
      await onSubmitDecision(decision);
    } finally {
      setBusy(false);
    }
  };

  const renderBucket = (title: string, items: ReviewFinding[]) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
      <h4 style={{ margin: "4px 0 0", fontSize: "0.84rem", fontWeight: 600 }}>
        {title} ({items.length})
      </h4>
      {items.length === 0 ? (
        <div className="muted-text" style={{ fontSize: "0.76rem" }}>
          {m.gate.emptyBucket}
        </div>
      ) : (
        items.map((f) => (
          <label key={f.id} className="finding-row" style={{ flexDirection: "row", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={selectedIds.includes(f.id)}
              onChange={() => toggleId(f.id)}
              style={{ marginTop: 3 }}
            />
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
                <span className="mono">[{f.id}]</span>
                <strong style={{ color: "var(--text)" }}>{f.title}</strong>
                <span className={`badge badge-${f.severity}`}>{m.severity[f.severity]}</span>
                {f.sources.map((s) => (
                  <span key={s} className="badge">
                    {stepTitle(s)}
                  </span>
                ))}
              </div>
              <div style={{ marginTop: 4, fontSize: "0.82rem", color: "var(--text-soft)" }}>{f.detail}</div>
              {f.conflictSummary && (
                <div style={{ marginTop: 4, fontSize: "0.8rem", color: "var(--warn)" }}>
                  {m.gate.conflictPrefix}
                  {f.conflictSummary}
                </div>
              )}
            </div>
          </label>
        ))
      )}
    </div>
  );

  return (
    <div className="sf-modal-backdrop" onMouseDown={onMinimize}>
      <div className="sf-modal-card wide" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sf-modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <strong style={{ fontSize: "0.98rem" }}>
              ⚑ {m.gate.title} · {stepTitle(pendingGate.stepId)}
              {pendingGate.iteration
                ? ` (${m.gate.iteration.replace("{n}", String(pendingGate.iteration))})`
                : ""}
            </strong>
            {review && <span className={`badge badge-${review.verdict}`}>{m.verdict[review.verdict]}</span>}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onMinimize}>
            {m.run.minimizeGate}
          </button>
        </div>

        <div className="sf-modal-body">
          <div className="muted-text">{pendingGate.prompt ?? m.gate.defaultPrompt}</div>

          {review && (
            <>
              <div className="step-card">
                <strong style={{ fontSize: "0.84rem" }}>{m.gate.summaryTitle}</strong>
                <div style={{ fontSize: "0.85rem" }}>{review.summary}</div>
              </div>
              {renderBucket(m.gate.bucketActionable, review.actionable)}
              {renderBucket(m.gate.bucketTradeoffs, review.tradeoffs)}
              {renderBucket(m.gate.bucketScopeRisks, review.scopeRisks)}
              {review.noopNotes.length > 0 && (
                <div className="step-card">
                  <strong style={{ fontSize: "0.84rem" }}>{m.gate.noopNotesTitle}</strong>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {review.noopNotes.map((n, i) => (
                      <li key={i} className="muted-text">
                        {n}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          {!review && pendingGate.upstream && pendingGate.upstream.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {pendingGate.upstream.map((u) => (
                <div key={u.stepId} className="step-card">
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <strong>{stepTitle(u.stepId)}</strong>
                    <span className="badge">{u.type}</span>
                    {u.provider && <span className="badge">{u.provider}</span>}
                  </div>
                  <div style={{ fontSize: "0.84rem", whiteSpace: "pre-wrap" }}>{u.summary}</div>
                </div>
              ))}
            </div>
          )}

          <label>
            {m.gate.humanNoteLabel}
            <textarea
              rows={3}
              value={humanNote}
              onChange={(e) => setHumanNote(e.target.value)}
              placeholder={m.gate.humanNotePlaceholder}
            />
          </label>

          <div>
            <div style={{ fontSize: "0.78rem", fontWeight: 500, color: "var(--text-soft)", marginBottom: 6 }}>
              {m.gate.extraLensesLabel}
            </div>
            <div className="chip-row">
              {lenses.map((lens) => (
                <button
                  key={lens.id}
                  type="button"
                  className={`chip ${extraLenses.includes(lens.id) ? "selected" : ""}`}
                  onClick={() => toggleLens(lens.id)}
                >
                  {formatLensName(lens)}
                </button>
              ))}
            </div>
          </div>

          <div className="step-card">
            <label style={{ flexDirection: "row", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={saveAsLens}
                onChange={(e) => setSaveAsLens(e.target.checked)}
              />
              <strong style={{ color: "var(--text)" }}>{m.gate.saveAsLensToggle}</strong>
            </label>
            {saveAsLens && (
              <>
                {saveBlockedByEmptyNote && (
                  <div style={{ fontSize: "0.8rem", color: "var(--warn)" }}>{m.gate.saveBlockedWarning}</div>
                )}
                <div className="grid-2">
                  <label>
                    {m.gate.lensIdLabel}
                    <input value={lensId} onChange={(e) => setLensId(e.target.value)} />
                  </label>
                  <label>
                    {m.gate.lensNameLabel}
                    <input value={lensName} onChange={(e) => setLensName(e.target.value)} />
                  </label>
                  <label>
                    {m.gate.lensTagsLabel}
                    <input value={lensTags} onChange={(e) => setLensTags(e.target.value)} />
                  </label>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="sf-modal-foot" style={{ flexWrap: "wrap", justifyContent: "flex-end" }}>
          {pendingGate.allowedActions.map((action) => {
            const disabled = busy || (action !== "abort" && saveBlockedByEmptyNote);
            const actionLabels = m.gateAction as Record<string, string>;
            return (
              <button
                key={action}
                type="button"
                className={ACTION_CLASSES[action] ?? "btn btn-secondary"}
                disabled={disabled}
                onClick={() => void submitAction(action)}
              >
                {actionLabels[action] ?? action}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
