import { useEffect, useRef, useState } from "react";
import type { NormalizedStreamEntry } from "@simpleflow/core/contracts";

const KIND_BADGE: Record<NormalizedStreamEntry["kind"], { tag: string; color: string }> = {
  cmd: { tag: "Cmd", color: "var(--accent, #2563eb)" },
  tool: { tag: "Tool", color: "#0891b2" },
  thinking: { tag: "Thinking", color: "#7c3aed" },
  assistant: { tag: "Assistant", color: "#059669" },
  stderr: { tag: "Stderr", color: "#dc2626" },
  info: { tag: "Info", color: "var(--muted, #64748b)" },
  raw: { tag: "Raw", color: "var(--muted, #64748b)" },
};

interface NormalizedStreamViewProps {
  entries: NormalizedStreamEntry[];
  rawLines: string[];
  isRunning?: boolean;
  emptyText: string;
  maxHeight?: number | "none";
}

export function NormalizedStreamView({
  entries,
  rawLines,
  isRunning,
  emptyText,
  maxHeight = 320,
}: NormalizedStreamViewProps) {
  const [showRaw, setShowRaw] = useState(false);
  const [expandedIdx, setExpandedIdx] = useState<Set<number>>(() => new Set());
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !isRunning) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries.length, rawLines.length, isRunning, showRaw]);

  const toggleIdx = (idx: number) => {
    setExpandedIdx((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0 }}>
      {rawLines.length > 0 && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ fontSize: "0.72rem", padding: "2px 8px" }}
            onClick={() => setShowRaw((v) => !v)}
          >
            {showRaw ? "Actions View" : `Raw JSONL (${rawLines.length})`}
          </button>
        </div>
      )}

      {showRaw ? (
        <div
          ref={containerRef}
          className="log-box mono"
          style={{ flex: 1, maxHeight, fontSize: "0.73rem", overflowY: "auto" }}
        >
          {rawLines.join("") || emptyText}
        </div>
      ) : entries.length === 0 ? (
        <div className="log-box" style={{ flex: 1, maxHeight }}>
          {emptyText}
        </div>
      ) : (
        <div
          ref={containerRef}
          className="log-box"
          style={{
            flex: 1,
            maxHeight,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            whiteSpace: "normal",
          }}
        >
          {entries.map((entry, idx) => {
            const meta = KIND_BADGE[entry.kind];
            const hasExtra = Boolean(entry.detail && entry.detail.trim() !== entry.label.trim());
            const isExpanded = expandedIdx.has(idx);
            return (
              <div
                key={`${entry.id ?? idx}-${entry.kind}`}
                style={{
                  borderLeft: `2px solid ${meta.color}`,
                  paddingLeft: 8,
                  display: "flex",
                  flexDirection: "column",
                  gap: 3,
                }}
              >
                <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                  <span
                    className="mono"
                    style={{
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      color: meta.color,
                      flexShrink: 0,
                    }}
                  >
                    [{meta.tag}]
                  </span>
                  <span
                    className={entry.kind === "cmd" || entry.kind === "tool" ? "mono" : undefined}
                    style={{ fontSize: "0.78rem", wordBreak: "break-word", flex: 1, minWidth: 0 }}
                  >
                    {entry.label}
                  </span>
                  {hasExtra && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ fontSize: "0.68rem", padding: "0 6px" }}
                      onClick={() => toggleIdx(idx)}
                    >
                      {isExpanded ? "▾" : "▸"}
                    </button>
                  )}
                </div>
                {isExpanded && entry.detail && (
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      fontSize: "0.72rem",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      opacity: 0.9,
                    }}
                  >
                    {entry.detail}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
