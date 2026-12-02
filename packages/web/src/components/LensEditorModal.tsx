import { useEffect, useState } from "react";
import type { Flow, InlineLens, Lens } from "@simpleflow/core/contracts";
import { useI18n } from "../i18n/index.js";
import {
  suggestForkLensId,
  type ResolvedLens,
} from "../utils/lensHelpers.js";

export type LensSaveScope = "library" | "inline";

interface LensEditorModalProps {
  lens: ResolvedLens | null;
  existingIds: string[];
  allowInline?: boolean;
  defaultScope?: LensSaveScope;
  replaceContextNodeName?: string;
  referencedFlows?: Flow[];
  onClose: () => void;
  onSaveLibrary: (lens: Omit<Lens, "source" | "filePath">, isUpdate: boolean) => Promise<void>;
  onSaveInline?: (lens: InlineLens, replaceOldId?: string) => void;
  onReplaceLibraryFork?: (oldId: string, newId: string) => void;
  onDeleteLibrary?: (id: string) => Promise<void>;
  onDeleteInline?: (id: string) => void;
  onOpenFlow?: (flowId: string) => void;
}

export function LensEditorModal(props: LensEditorModalProps) {
  const { m, flowTitle } = useI18n();
  const isPresetView = props.lens?.origin === "preset";
  const [forkingFromId, setForkingFromId] = useState<string | null>(null);
  const [scope, setScope] = useState<LensSaveScope>(() => {
    if (props.lens?.origin === "inline") return "inline";
    return props.defaultScope ?? "library";
  });

  const isCreating = !props.lens || forkingFromId !== null;
  const isReadOnly = isPresetView && forkingFromId === null;

  const [id, setId] = useState(props.lens?.id ?? "");
  const [name, setName] = useState(props.lens?.name ?? "");
  const [tagsText, setTagsText] = useState((props.lens?.tags ?? ["review"]).join(", "));
  const [description, setDescription] = useState(props.lens?.description ?? "");
  const [prompt, setPrompt] = useState(props.lens?.prompt ?? "");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.onClose]);

  const startFork = (targetScope: LensSaveScope) => {
    if (!props.lens) return;
    const taken = new Set(props.existingIds);
    const nextId = suggestForkLensId(props.lens.id, taken);
    setForkingFromId(props.lens.id);
    setScope(targetScope);
    setId(nextId);
    setName(`${props.lens.name} (Custom)`);
    setLocalError(null);
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnly) return;
    const trimmedId = id.trim();
    const trimmedName = name.trim();
    const trimmedPrompt = prompt.trim();
    if (!/^[a-z0-9][a-z0-9-_]*$/.test(trimmedId)) {
      setLocalError("ID must be lowercase slug (a-z, 0-9, -, _).");
      return;
    }
    if (!trimmedName || !trimmedPrompt) return;

    const payload: InlineLens = {
      id: trimmedId,
      name: trimmedName,
      tags: tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      description: description.trim(),
      prompt: trimmedPrompt,
    };

    setLocalError(null);
    setBusy(true);
    try {
      if (scope === "inline" && props.onSaveInline) {
        props.onSaveInline(payload, forkingFromId ?? undefined);
        props.onClose();
        return;
      }
      const isUpdate = !isCreating && props.lens?.origin === "user";
      await props.onSaveLibrary(payload, isUpdate);
      if (forkingFromId && props.onReplaceLibraryFork) {
        props.onReplaceLibraryFork(forkingFromId, payload.id);
      }
      props.onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePromoteToLibrary = async () => {
    if (!props.lens || props.lens.origin !== "inline") return;
    setBusy(true);
    setLocalError(null);
    try {
      await props.onSaveLibrary(
        {
          id: id.trim(),
          name: name.trim(),
          tags: tagsText
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          description: description.trim(),
          prompt: prompt.trim(),
        },
        false
      );
      props.onDeleteInline?.(props.lens.id);
      props.onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!props.lens || props.lens.origin === "preset") return;
    setBusy(true);
    try {
      if (props.lens.origin === "inline") {
        props.onDeleteInline?.(props.lens.id);
      } else if (props.onDeleteLibrary) {
        await props.onDeleteLibrary(props.lens.id);
      }
      props.onClose();
    } finally {
      setBusy(false);
    }
  };

  const originBadge = props.lens
    ? props.lens.origin === "preset"
      ? m.lens.originPreset
      : props.lens.origin === "inline"
        ? m.lens.originInline
        : m.lens.originUser
    : null;

  const heading = isReadOnly
    ? m.lens.viewPresetTitle
    : isCreating
      ? m.lens.createTitle
      : m.lens.editTitle;

  return (
    <div className="sf-modal-backdrop" onMouseDown={props.onClose}>
      <form
        className="sf-modal-card"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="sf-modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <strong style={{ fontSize: "0.96rem" }}>{heading}</strong>
            {originBadge && !forkingFromId && <span className="badge">{originBadge}</span>}
            {forkingFromId && <span className="badge badge-fork">Fork</span>}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {prompt && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleCopyPrompt()}>
                {copied ? m.lens.copiedPrompt : m.lens.copyPromptBtn}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={props.onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className="sf-modal-body">
          {localError && <div className="error-banner">{localError}</div>}

          {isReadOnly && (
            <div className="step-card" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
              <span className="muted-text">{m.lens.presetReadonlyHint}</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-sm" onClick={() => startFork("library")}>
                  {props.replaceContextNodeName ? m.lens.forkAndReplaceBtn : m.lens.forkBtn}
                </button>
                {props.allowInline && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => startFork("inline")}
                  >
                    {m.lens.forkInlineBtn}
                  </button>
                )}
              </div>
            </div>
          )}

          {isCreating && props.allowInline && (
            <div>
              <div style={{ fontSize: "0.78rem", fontWeight: 500, color: "var(--text-soft)", marginBottom: 6 }}>
                {m.lens.scopeLabel}
              </div>
              <div className="sf-scope-choice">
                <button
                  type="button"
                  className={`sf-scope-option ${scope === "library" ? "active" : ""}`}
                  onClick={() => setScope("library")}
                >
                  <strong>{m.lens.originUser}</strong>
                  <span className="muted-text" style={{ fontSize: "0.72rem" }}>
                    {m.lens.scopeLibrary}
                  </span>
                </button>
                <button
                  type="button"
                  className={`sf-scope-option ${scope === "inline" ? "active" : ""}`}
                  onClick={() => setScope("inline")}
                >
                  <strong>{m.lens.originInline}</strong>
                  <span className="muted-text" style={{ fontSize: "0.72rem" }}>
                    {m.lens.scopeInline}
                  </span>
                </button>
              </div>
            </div>
          )}

          <div className="grid-2">
            <label>
              {m.lens.slugLabel}
              <input
                className="mono"
                value={id}
                onChange={(e) => setId(e.target.value)}
                disabled={!isCreating}
                placeholder="api-boundary-check"
                required
              />
            </label>
            <label>
              {m.lens.nameLabel}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={isReadOnly}
                placeholder="接口边界一致性检查"
                required
              />
            </label>
          </div>

          <div className="grid-2">
            <label>
              {m.lens.tagsLabel}
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                disabled={isReadOnly}
                placeholder="architecture, review"
              />
            </label>
            <label>
              {m.lens.descLabel}
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={isReadOnly}
              />
            </label>
          </div>

          <label>
            {m.lens.promptLabel}
            <textarea
              rows={8}
              className="mono"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              readOnly={isReadOnly}
              required
            />
          </label>

          {props.referencedFlows && props.referencedFlows.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: "0.78rem", fontWeight: 500, color: "var(--text-soft)" }}>
                {m.lens.referencedByTitle} ({props.referencedFlows.length})
              </div>
              <div className="chip-row">
                {props.referencedFlows.map((flow) => (
                  <button
                    key={flow.id}
                    type="button"
                    className="chip"
                    onClick={() => {
                      props.onOpenFlow?.(flow.id);
                      props.onClose();
                    }}
                  >
                    ↗ {flowTitle(flow.id, flow.name)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="sf-modal-foot">
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {!isCreating && props.lens && props.lens.origin !== "preset" && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busy}
                onClick={() => void handleDelete()}
              >
                {m.lens.deleteBtn}
              </button>
            )}
            {!isCreating && props.lens?.origin === "inline" && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void handlePromoteToLibrary()}
              >
                {m.lens.promoteToLibBtn}
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={props.onClose}>
              {isReadOnly ? m.studio.close : m.studio.cancel}
            </button>
            {!isReadOnly && (
              <button type="submit" className="btn btn-sm" disabled={busy}>
                {busy ? m.lens.saving : m.lens.saveBtn}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
