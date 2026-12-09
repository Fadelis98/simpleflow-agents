import { useEffect, useState } from "react";
import {
  applyNodeKindDefaults,
  DEFAULT_GATE_ACTIONS,
  resolveEffectiveAccess,
  type Flow,
  type FlowNode,
  type FlowNodeKind,
  type GateAction,
  type NodeAccess,
  type SessionMode,
} from "@simpleflow/core/contracts";
import type { ProviderInfo } from "../api/client.js";
import { useI18n } from "../i18n/index.js";
import { getLensCategory } from "../utils/flowNodes.js";
import type { ResolvedLens } from "../utils/lensHelpers.js";

type InspectorTab = "config" | "prompt" | "lenses";

interface NodeInspectorProps {
  flow: Flow;
  node: FlowNode;
  lenses: ResolvedLens[];
  providers: ProviderInfo[];
  onClose: () => void;
  onUpdateNode: (nodeId: string, patch: Partial<FlowNode>) => void;
  onDeleteNode: (nodeId: string) => void;
  onInspectLens: (nodeId: string, lensId: string) => void;
  onCreateLensForNode: (nodeId: string) => void;
}

export function NodeInspector({
  flow,
  node,
  lenses,
  providers,
  onClose,
  onUpdateNode,
  onDeleteNode,
  onInspectLens,
  onCreateLensForNode,
}: NodeInspectorProps) {
  const { m, stepTitle, lensName, lensDesc } = useI18n();
  const [tab, setTab] = useState<InspectorTab>("config");
  const [search, setSearch] = useState("");

  useEffect(() => {
    if ((node.kind === "gate" || node.kind === "check") && tab === "lenses") {
      setTab("config");
    }
  }, [node.kind, tab]);

  const lensMap = new Map(lenses.map((l) => [l.id, l]));
  const mounted = node.lenses ?? [];
  const supportsLenses = node.kind !== "gate" && node.kind !== "check";
  const supportsProvider = node.kind !== "gate" && node.kind !== "check";
  const providerChoices =
    node.kind === "synthesize" ? providers : providers.filter((p) => p.capabilities.tier === "cli");
  const otherNodes = flow.nodes.filter((n) => n.id !== node.id);

  const toggleLens = (lensId: string) => {
    const next = mounted.includes(lensId) ? mounted.filter((id) => id !== lensId) : [...mounted, lensId];
    onUpdateNode(node.id, { lenses: next });
  };

  const toggleGateAction = (action: GateAction) => {
    const cur = node.allowed_actions ?? DEFAULT_GATE_ACTIONS;
    const next = cur.includes(action) ? cur.filter((a) => a !== action) : [...cur, action];
    if (next.length > 0) {
      onUpdateNode(node.id, { allowed_actions: next });
    }
  };

  const filteredLenses = lenses.filter((l) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      l.name.toLowerCase().includes(q) ||
      l.id.toLowerCase().includes(q) ||
      l.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return (
    <aside className="sf-floating-card" aria-label="Node Editor">
      <div className="sf-floating-card-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span className={`sf-kind-dot kind-${node.kind}`} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: "0.9rem", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {stepTitle(node.id, node.name)}
            </div>
            <div className="mono muted-text" style={{ fontSize: "0.71rem" }}>
              {node.id}
            </div>
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} title={m.studio.close}>
          ✕
        </button>
      </div>

      <div className="sf-floating-card-tabs">
        <button
          type="button"
          className={`sf-card-tab ${tab === "config" ? "active" : ""}`}
          onClick={() => setTab("config")}
        >
          {m.inspector.tabConfig}
        </button>
        <button
          type="button"
          className={`sf-card-tab ${tab === "prompt" ? "active" : ""}`}
          onClick={() => setTab("prompt")}
        >
          {m.inspector.tabPrompt}
        </button>
        {supportsLenses && (
          <button
            type="button"
            className={`sf-card-tab ${tab === "lenses" ? "active" : ""}`}
            onClick={() => setTab("lenses")}
          >
            {m.inspector.tabLenses} ({mounted.length})
          </button>
        )}
      </div>

      <div className="sf-floating-card-body">
        {tab === "config" && (
          <>
            <div className="grid-2">
              <label>
                {m.inspector.displayName}
                <input
                  value={node.name ?? ""}
                  onChange={(e) => onUpdateNode(node.id, { name: e.target.value || undefined })}
                  placeholder={node.id}
                />
              </label>
              <label>
                {m.inspector.nodeKind}
                <select
                  value={node.kind}
                  onChange={(e) => {
                    const nextKind = e.target.value as FlowNodeKind;
                    const defaulted = applyNodeKindDefaults({ ...node, kind: nextKind });
                    onUpdateNode(node.id, defaulted);
                  }}
                >
                  <option value="agent">{m.nodeType.agent}</option>
                  <option value="synthesize">{m.nodeType.synthesize}</option>
                  <option value="gate">{m.nodeType.gate}</option>
                  <option value="check">{m.nodeType.check}</option>
                </select>
              </label>
            </div>

            {supportsProvider && (
              <div className="grid-2">
                <label>
                  {m.inspector.providerOverride}
                  <select
                    value={node.provider ?? ""}
                    onChange={(e) => onUpdateNode(node.id, { provider: e.target.value || undefined })}
                  >
                    <option value="">{m.inspector.useFlowDefault}</option>
                    {providerChoices.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id} ({p.kind})
                      </option>
                    ))}
                  </select>
                </label>

                {node.kind === "agent" && (
                  <label>
                    {m.inspector.sessionMode}
                    <select
                      value={node.session_mode ?? "fresh"}
                      onChange={(e) =>
                        onUpdateNode(node.id, { session_mode: e.target.value as SessionMode })
                      }
                    >
                      <option value="fresh">{m.sessionMode.fresh}</option>
                      <option value="resume">{m.sessionMode.resume}</option>
                      <option value="fork">{m.sessionMode.fork}</option>
                    </select>
                  </label>
                )}
              </div>
            )}

            {supportsProvider && (
              <label>
                Access
                <select
                  value={resolveEffectiveAccess(node) ?? "write"}
                  onChange={(e) => {
                    const nextAccess = e.target.value as NodeAccess;
                    onUpdateNode(node.id, {
                      access: nextAccess,
                      readonly: nextAccess !== "write",
                    });
                  }}
                >
                  <option value="none">none (text-only / no tools)</option>
                  <option value="readonly">readonly (inspect only)</option>
                  <option value="write">write (full workspace edits)</option>
                </select>
              </label>
            )}

            {node.kind === "agent" && (
              <>
                <label>
                  {m.inspector.sessionFrom}
                  <input
                    value={
                      Array.isArray(node.session_from)
                        ? node.session_from.join(", ")
                        : (node.session_from ?? "")
                    }
                    onChange={(e) => {
                      const items = e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      onUpdateNode(node.id, {
                        session_from:
                          items.length === 0 ? undefined : items.length === 1 ? items[0] : items,
                      });
                    }}
                    placeholder={otherNodes.map((n) => n.id).slice(0, 3).join(", ")}
                  />
                </label>
              </>
            )}

            {node.kind === "check" && (
              <>
                <label>
                  Command (one arg per line)
                  <textarea
                    rows={3}
                    value={(node.cmd ?? []).join("\n")}
                    onChange={(e) => {
                      const lines = e.target.value.split("\n").filter((l) => l.length > 0);
                      onUpdateNode(node.id, { cmd: lines.length > 0 ? lines : undefined });
                    }}
                    placeholder={"python3\n{{pack.resources}}/check.py"}
                  />
                </label>
                <label>
                  SHA-256 (optional)
                  <input
                    value={node.sha256 ?? ""}
                    onChange={(e) => onUpdateNode(node.id, { sha256: e.target.value.trim() || undefined })}
                    placeholder="64-char hex digest"
                  />
                </label>
                <label>
                  Timeout (ms)
                  <input
                    type="number"
                    min={1}
                    value={node.timeout_ms ?? ""}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateNode(node.id, {
                        timeout_ms: Number.isFinite(val) && val > 0 ? Math.floor(val) : undefined,
                      });
                    }}
                    placeholder="300000"
                  />
                </label>
              </>
            )}

            {node.kind === "gate" && (
              <>
                <label>
                  {m.inspector.reviewFrom}
                  <select
                    value={node.review_from ?? ""}
                    onChange={(e) => onUpdateNode(node.id, { review_from: e.target.value || undefined })}
                  >
                    <option value="">{m.inspector.autoUpstream}</option>
                    {otherNodes
                      .filter((n) => n.kind === "synthesize")
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.id}
                        </option>
                      ))}
                  </select>
                </label>
                <div>
                  <div style={{ fontSize: "0.78rem", fontWeight: 500, color: "var(--text-soft)", marginBottom: 6 }}>
                    {m.studio.gateActions}
                  </div>
                  <div className="chip-row">
                    {[...new Set([...DEFAULT_GATE_ACTIONS, ...(node.allowed_actions ?? [])])].map(
                      (action) => {
                        const active = (node.allowed_actions ?? DEFAULT_GATE_ACTIONS).includes(action);
                        const actionLabels = m.gateAction as Record<string, string>;
                        return (
                          <button
                            key={action}
                            type="button"
                            className={`chip ${active ? "selected" : ""}`}
                            onClick={() => toggleGateAction(action)}
                          >
                            {actionLabels[action] ?? action}
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {tab === "prompt" && (
          <>
            <label>
              {m.inspector.promptLabel}
              <textarea
                rows={9}
                className="mono"
                value={node.prompt ?? ""}
                onChange={(e) => onUpdateNode(node.id, { prompt: e.target.value || undefined })}
                placeholder={m.inspector.promptPlaceholder}
              />
            </label>
            {supportsProvider && (
              <label>
                {m.inspector.nodeInject}
                <textarea
                  rows={4}
                  value={node.inject ?? ""}
                  onChange={(e) => onUpdateNode(node.id, { inject: e.target.value || undefined })}
                  placeholder={m.inspector.nodeInjectPlaceholder}
                />
              </label>
            )}
          </>
        )}

        {tab === "lenses" && supportsLenses && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong style={{ fontSize: "0.8rem" }}>
                {m.inspector.mountedLenses} ({mounted.length})
              </strong>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onCreateLensForNode(node.id)}
              >
                + {m.lens.newLens}
              </button>
            </div>

            {mounted.length === 0 ? (
              <div className="muted-text" style={{ fontSize: "0.76rem" }}>
                {m.inspector.noMounted}
              </div>
            ) : (
              <div className="chip-row">
                {mounted.map((id) => {
                  const lens = lensMap.get(id);
                  const cat = getLensCategory(lens);
                  return (
                    <span
                      key={id}
                      className="lens-pill"
                      onClick={() => onInspectLens(node.id, id)}
                    >
                      <span className={`lens-pill-dot dot-${cat}`} />
                      <span>{lens?.name ?? id}</span>
                      <button
                        type="button"
                        className="lens-pill-remove"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleLens(id);
                        }}
                        title={m.inspector.remove}
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={m.inspector.searchLens}
            />

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {filteredLenses.map((lens) => {
                const active = mounted.includes(lens.id);
                const cat = getLensCategory(lens);
                return (
                  <div key={lens.id} className="sf-lens-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="sf-lens-row-title">
                        <span className={`lens-pill-dot dot-${cat}`} />
                        <span>{lensName(lens)}</span>
                      </div>
                      {lensDesc(lens) && <div className="sf-lens-row-desc">{lensDesc(lens)}</div>}
                    </div>
                    <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onInspectLens(node.id, lens.id)}
                      >
                        {m.inspector.editLens}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${active ? "btn-secondary" : ""}`}
                        onClick={() => toggleLens(lens.id)}
                      >
                        {active ? "✓" : "+"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="sf-floating-card-foot">
        {flow.nodes.length > 1 ? (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => onDeleteNode(node.id)}
          >
            {m.canvas.deleteNode}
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
