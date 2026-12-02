import { useEffect, useState } from "react";
import type { ProviderInfo } from "../api/client.js";
import { useI18n } from "../i18n/index.js";

interface RunLaunchModalProps {
  flowName: string;
  task: string;
  cwd: string;
  codingProvider: string;
  decisionProvider: string;
  globalInject: string;
  providers: ProviderInfo[];
  parseError: string | null;
  busy: boolean;
  onChangeTask: (v: string) => void;
  onChangeCwd: (v: string) => void;
  onChangeCodingProvider: (v: string) => void;
  onChangeDecisionProvider: (v: string) => void;
  onChangeGlobalInject: (v: string) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}

export function RunLaunchModal(props: RunLaunchModalProps) {
  const { m } = useI18n();
  const [showAdvanced, setShowAdvanced] = useState(false);
  const codingChoices = props.providers.filter((p) => p.capabilities.tier === "cli");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!props.task.trim() || props.parseError) return;
    await props.onSubmit();
  };

  return (
    <div className="sf-modal-backdrop" onMouseDown={props.onClose}>
      <form
        className="sf-modal-card"
        style={{ maxWidth: 540 }}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="sf-modal-head">
          <div>
            <strong style={{ fontSize: "0.95rem" }}>{m.studio.launchModalTitle}</strong>
            <div className="muted-text" style={{ fontSize: "0.76rem" }}>
              {props.flowName} · {m.studio.launchModalSub}
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={props.onClose}>
            ✕
          </button>
        </div>

        <div className="sf-modal-body">
          {props.parseError && <div className="error-banner">{props.parseError}</div>}

          <label>
            {m.studio.taskLabel}
            <textarea
              autoFocus
              rows={4}
              value={props.task}
              onChange={(e) => props.onChangeTask(e.target.value)}
              placeholder={m.studio.taskPlaceholder}
              required
            />
          </label>

          <div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? "▾" : "▸"} {m.studio.advancedBtn} ({props.codingProvider} /{" "}
              {props.decisionProvider})
            </button>
          </div>

          {showAdvanced && (
            <div className="step-card">
              <label>
                {m.studio.cwdLabel}
                <input
                  className="mono"
                  value={props.cwd}
                  onChange={(e) => props.onChangeCwd(e.target.value)}
                />
              </label>
              <div className="grid-2">
                <label>
                  {m.studio.codingProvider}
                  <select
                    value={props.codingProvider}
                    onChange={(e) => props.onChangeCodingProvider(e.target.value)}
                  >
                    {codingChoices.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id} ({p.kind})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {m.studio.decisionProvider}
                  <select
                    value={props.decisionProvider}
                    onChange={(e) => props.onChangeDecisionProvider(e.target.value)}
                  >
                    {props.providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id} ({p.kind})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                {m.studio.globalInject}
                <textarea
                  rows={2}
                  value={props.globalInject}
                  onChange={(e) => props.onChangeGlobalInject(e.target.value)}
                  placeholder={m.studio.globalInjectPlaceholder}
                />
              </label>
            </div>
          )}
        </div>

        <div className="sf-modal-foot">
          <button type="button" className="btn btn-secondary btn-sm" onClick={props.onClose}>
            {m.studio.cancel}
          </button>
          <button
            type="submit"
            className="btn btn-sm"
            disabled={props.busy || Boolean(props.parseError) || !props.task.trim()}
          >
            ▶ {props.busy ? m.studio.launching : m.studio.launchNow}
          </button>
        </div>
      </form>
    </div>
  );
}
