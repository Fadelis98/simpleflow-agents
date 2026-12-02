import { useEffect, useState } from "react";
import type { FlowNode } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { getLensCategory } from "../utils/flowNodes.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";

interface NodeLensPickerProps {
  node: FlowNode;
  lenses: ResolvedLens[];
  onClose: () => void;
  onToggleLens: (lensId: string) => void;
  onEditLens: (lens: ResolvedLens) => void;
  onCreateLens: () => void;
}

export function NodeLensPicker({
  node,
  lenses,
  onClose,
  onToggleLens,
  onEditLens,
  onCreateLens,
}: NodeLensPickerProps) {
  const { m, stepTitle, lensName, lensDesc } = useI18n();
  const [query, setQuery] = useState("");
  const attached = new Set(node.lenses ?? []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const filtered = lenses.filter((l) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      l.name.toLowerCase().includes(q) ||
      l.id.toLowerCase().includes(q) ||
      l.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return (
    <div className="sf-modal-backdrop" onMouseDown={onClose}>
      <div
        className="sf-modal-card"
        style={{ maxWidth: 460 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="sf-modal-head">
          <div>
            <strong style={{ fontSize: "0.92rem" }}>{m.lens.pickerTitle}</strong>
            <div className="muted-text" style={{ fontSize: "0.74rem" }}>
              {stepTitle(node.id, node.name)} · {attached.size} {m.inspector.attached}
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="sf-modal-body" style={{ gap: 10 }}>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={m.inspector.searchLens}
          />

          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 340, overflowY: "auto" }}>
            {filtered.map((lens) => {
              const isAttached = attached.has(lens.id);
              const cat = getLensCategory(lens);
              const originText =
                lens.origin === "inline"
                  ? m.lens.originInline
                  : lens.origin === "user"
                    ? m.lens.originUser
                    : m.lens.originPreset;
              return (
                <div key={lens.id} className="sf-lens-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="sf-lens-row-title">
                      <span className={`lens-pill-dot dot-${cat}`} />
                      <span>{lensName(lens)}</span>
                      <span className="badge" style={{ fontSize: "0.66rem" }}>
                        {originText}
                      </span>
                    </div>
                    {lensDesc(lens) && <div className="sf-lens-row-desc">{lensDesc(lens)}</div>}
                  </div>
                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onEditLens(lens)}
                    >
                      {m.inspector.editLens}
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${isAttached ? "btn-secondary" : ""}`}
                      onClick={() => onToggleLens(lens.id)}
                    >
                      {isAttached ? `✓ ${m.inspector.attached}` : `+ ${m.inspector.attach}`}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="sf-modal-foot">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onCreateLens}>
            {m.lens.createAndAttach}
          </button>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            {m.studio.close}
          </button>
        </div>
      </div>
    </div>
  );
}
