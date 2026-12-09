import { useRef, useState } from "react";
import { useI18n } from "../i18n/index.js";

interface ScriptEditorPaneProps {
  script: string;
  parseError: string | null;
  readOnly?: boolean;
  canAutoGroup?: boolean;
  hasGroups?: boolean;
  onChangeScript?: (next: string) => void;
  onFormat?: () => void;
  onFormatGroup?: () => void;
  onFormatUngroup?: () => void;
  onExportPortable?: () => Promise<string>;
}

export function ScriptEditorPane({
  script,
  parseError,
  readOnly = false,
  canAutoGroup = false,
  hasGroups = false,
  onChangeScript,
  onFormat,
  onFormatGroup,
  onFormatUngroup,
  onExportPortable,
}: ScriptEditorPaneProps) {
  const { m } = useI18n();
  const [copied, setCopied] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handleExport = async () => {
    if (!onExportPortable) return;
    setExportStatus(null);
    const bundled = await onExportPortable();
    await handleCopy(bundled);
    const blob = new Blob([bundled], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "workflow.sf";
    a.click();
    URL.revokeObjectURL(url);
    setExportStatus(m.script.exportedNotice);
    setTimeout(() => setExportStatus(null), 2500);
  };

  return (
    <div className="sf-script-pane">
      <div className="sf-script-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontSize: "0.88rem" }}>{m.script.title}</strong>
          <span className={`badge ${parseError ? "badge-FAILED" : "badge-COMPLETED"}`}>
            {parseError ? m.script.invalid : m.script.valid}
          </span>
          {exportStatus && <span className="badge badge-PASS">{exportStatus}</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {!readOnly && onFormat && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onFormat} disabled={Boolean(parseError)}>
              {m.script.formatBtn}
            </button>
          )}
          {!readOnly && onFormatGroup && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onFormatGroup}
              disabled={Boolean(parseError) || !canAutoGroup}
            >
              {m.canvas.autoGroup}
            </button>
          )}
          {!readOnly && onFormatUngroup && hasGroups && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onFormatUngroup}
              disabled={Boolean(parseError)}
            >
              {m.canvas.ungroupAll}
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleCopy(script)}>
            {copied ? m.script.copiedBtn : m.script.copyBtn}
          </button>
          {onExportPortable && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleExport()}>
              ⤓ {m.script.exportPortableBtn}
            </button>
          )}
          {!readOnly && onChangeScript && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".sf,.txt"
                style={{ display: "none" }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then((txt) => onChangeScript(txt));
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => fileRef.current?.click()}
              >
                {m.script.importBtn}
              </button>
            </>
          )}
        </div>
      </div>

      {parseError && <div className="error-banner">{parseError}</div>}

      <textarea
        className="sf-script-textarea mono"
        value={script}
        readOnly={readOnly}
        spellCheck={false}
        onChange={(e) => onChangeScript?.(e.target.value)}
      />
    </div>
  );
}
