import { useState } from "react";
import { useI18n } from "../i18n/index.js";
import { getLensCategory, LENS_DRAG_MIME } from "../utils/flowNodes.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";

interface LensTrayPopoverProps {
  lenses: ResolvedLens[];
  onClose: () => void;
  onEditLens: (lens: ResolvedLens) => void;
  onCreateLens: () => void;
  onOpenGallery: () => void;
}

export function LensTrayPopover({
  lenses,
  onClose,
  onEditLens,
  onCreateLens,
  onOpenGallery,
}: LensTrayPopoverProps) {
  const { m, lensName, lensDesc } = useI18n();
  const [query, setQuery] = useState("");

  const visible = lenses.filter((l) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      l.id.toLowerCase().includes(q) ||
      l.name.toLowerCase().includes(q) ||
      l.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return (
    <div className="sf-popover-card sf-lens-tray">
      <div className="sf-floating-card-head">
        <div>
          <strong style={{ fontSize: "0.88rem" }}>
            {m.studio.lensesTrayBtn} ({lenses.length})
          </strong>
          <div className="muted-text" style={{ fontSize: "0.72rem" }}>
            ⋮⋮ {m.lens.dragTip}
          </div>
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <button type="button" className="btn btn-sm" onClick={onCreateLens}>
            + {m.lens.newLens}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="sf-floating-card-body" style={{ gap: 8 }}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={m.inspector.searchLens}
        />
        {visible.map((lens) => {
          const cat = getLensCategory(lens);
          const originText =
            lens.origin === "inline"
              ? m.lens.originInline
              : lens.origin === "user"
                ? m.lens.originUser
                : m.lens.originPreset;
          return (
            <div
              key={lens.id}
              className="sf-lens-row"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(LENS_DRAG_MIME, lens.id);
                e.dataTransfer.setData("text/plain", lens.id);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => onEditLens(lens)}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="sf-lens-row-title">
                  <span className={`lens-pill-dot dot-${cat}`} />
                  <span>{lensName(lens)}</span>
                </div>
                {lensDesc(lens) && <div className="sf-lens-row-desc">{lensDesc(lens)}</div>}
              </div>
              <span className="badge" style={{ fontSize: "0.66rem", flexShrink: 0 }}>
                {originText}
              </span>
            </div>
          );
        })}
      </div>

      <div className="sf-floating-card-foot">
        <button type="button" className="btn btn-ghost btn-sm" style={{ width: "100%" }} onClick={onOpenGallery}>
          ↗ {m.studio.openGalleryBtn}
        </button>
      </div>
    </div>
  );
}
