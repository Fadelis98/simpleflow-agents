import { useMemo, useState } from "react";
import type { Flow, Lens } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import { getLensCategory } from "../utils/flowNodes.js";
import { countLensUsageInFlows, isUserOwnedSource, type ResolvedLens } from "../utils/lensHelpers.js";
import { LensEditorModal } from "./LensEditorModal.js";

type SourceFilter = "all" | "preset" | "user";

interface LensGalleryProps {
  lenses: Lens[];
  flows: Flow[];
  onSaveLens: (lens: Omit<Lens, "source" | "filePath">, isUpdate: boolean) => Promise<void>;
  onDeleteLens: (id: string) => Promise<void>;
  onOpenFlowInCanvas: (flowId: string) => void;
}

export function LensGallery({
  lenses,
  flows,
  onSaveLens,
  onDeleteLens,
  onOpenFlowInCanvas,
}: LensGalleryProps) {
  const { m, lensName, lensDesc } = useI18n();
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [modalLens, setModalLens] = useState<ResolvedLens | "new" | null>(null);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const lens of lenses) {
      for (const tag of lens.tags) set.add(tag);
    }
    return [...set].sort();
  }, [lenses]);

  const presetCount = lenses.filter((l) => !isUserOwnedSource(l.source)).length;
  const userCount = lenses.filter((l) => isUserOwnedSource(l.source)).length;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return lenses.filter((lens) => {
      if (sourceFilter === "preset" && isUserOwnedSource(lens.source)) return false;
      if (sourceFilter === "user" && !isUserOwnedSource(lens.source)) return false;
      if (activeTag && !lens.tags.includes(activeTag)) return false;
      if (!q) return true;
      return (
        lens.id.toLowerCase().includes(q) ||
        lens.name.toLowerCase().includes(q) ||
        lensName(lens).toLowerCase().includes(q) ||
        lens.description.toLowerCase().includes(q) ||
        lensDesc(lens).toLowerCase().includes(q) ||
        lens.prompt.toLowerCase().includes(q) ||
        lens.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [lenses, query, sourceFilter, activeTag]);

  const toResolved = (lens: Lens): ResolvedLens => ({
    id: lens.id,
    name: lens.name,
    tags: lens.tags,
    description: lens.description,
    prompt: lens.prompt,
    origin: isUserOwnedSource(lens.source) ? "user" : "preset",
    filePath: lens.filePath,
  });

  const statsText = m.lens.statsTotal
    .replace("{total}", String(lenses.length))
    .replace("{preset}", String(presetCount))
    .replace("{user}", String(userCount));

  return (
    <div className="sf-page-scroll">
      <div className="sf-page-container">
        <div className="sf-gallery-header">
          <div>
            <h1 className="sf-gallery-title">{m.lens.galleryTitle}</h1>
            <div className="muted-text" style={{ marginTop: 4 }}>
              {m.lens.gallerySubtitle} · {statsText}
            </div>
          </div>
          <button type="button" className="btn" onClick={() => setModalLens("new")}>
            + {m.lens.newLens}
          </button>
        </div>

        <div className="sf-gallery-filters">
          <div className="sf-gallery-toolbar">
            <input
              className="sf-gallery-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={m.lens.searchPlaceholder}
            />
            <div className="sf-segmented" role="group" aria-label="Lens source">
              {(["all", "preset", "user"] as SourceFilter[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`sf-seg-btn ${sourceFilter === key ? "active" : ""}`}
                  onClick={() => setSourceFilter(key)}
                >
                  {key === "all"
                    ? m.lens.filterAll
                    : key === "preset"
                      ? m.lens.filterPreset
                      : m.lens.filterUser}
                </button>
              ))}
            </div>
          </div>

          {allTags.length > 0 && (
            <div className="chip-row">
              <button
                type="button"
                className={`chip ${activeTag === null ? "selected" : ""}`}
                onClick={() => setActiveTag(null)}
              >
                {m.lens.allTags}
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`chip ${activeTag === tag ? "selected" : ""}`}
                  onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}
        </div>

        {visible.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "40px 20px" }}>
            <div className="muted-text">{m.lens.emptyGallery}</div>
          </div>
        ) : (
          <div className="sf-gallery-grid">
            {visible.map((lens) => {
              const cat = getLensCategory(lens);
              const usedFlows = countLensUsageInFlows(lens.id, flows);
              return (
                <article
                  key={lens.id}
                  className="sf-gallery-card"
                  onClick={() => setModalLens(toResolved(lens))}
                >
                  <div className="sf-gallery-card-head">
                    <div style={{ minWidth: 0 }}>
                      <div className="sf-gallery-card-title">
                        <span className={`lens-pill-dot dot-${cat}`} />
                        <span>{lensName(lens)}</span>
                      </div>
                      <div className="mono muted-text" style={{ fontSize: "0.72rem", marginTop: 2 }}>
                        {lens.id}
                      </div>
                    </div>
                    <span className="badge">
                      {isUserOwnedSource(lens.source)
                        ? lens.source === "global"
                          ? "Global"
                          : m.lens.originUser
                        : m.lens.originPreset}
                    </span>
                  </div>

                  {lensDesc(lens) && <div className="sf-gallery-card-desc">{lensDesc(lens)}</div>}

                  <div className="sf-gallery-prompt-preview">
                    <div className="sf-gallery-prompt-text">{lens.prompt}</div>
                  </div>

                  {lens.tags.length > 0 && (
                    <div className="chip-row">
                      {lens.tags.map((tag) => (
                        <span key={tag} className="sf-node-tag">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="sf-gallery-card-foot">
                    <span className="muted-text" style={{ fontSize: "0.74rem" }}>
                      {usedFlows.length > 0
                        ? m.lens.usedInFlows.replace("{n}", String(usedFlows.length))
                        : m.lens.unusedInFlows}
                    </span>
                    <span className="muted-text" style={{ fontSize: "0.74rem", fontWeight: 500 }}>
                      {isUserOwnedSource(lens.source) ? `${m.inspector.editLens} →` : `${m.lens.forkBtn} →`}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {modalLens && (
        <LensEditorModal
          lens={modalLens === "new" ? null : modalLens}
          existingIds={lenses.map((l) => l.id)}
          referencedFlows={
            modalLens === "new" ? undefined : countLensUsageInFlows(modalLens.id, flows)
          }
          onClose={() => setModalLens(null)}
          onSaveLibrary={onSaveLens}
          onDeleteLibrary={onDeleteLens}
          onOpenFlow={onOpenFlowInCanvas}
        />
      )}
    </div>
  );
}
