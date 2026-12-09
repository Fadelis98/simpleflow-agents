import { useState } from "react";
import type { SimpleFlowConfig } from "@simpleflow/core/contracts";
import type { ProviderInfo } from "../api/client.js";
import { useI18n } from "../i18n/index.js";

interface ProviderSettingsProps {
  config: SimpleFlowConfig;
  providers: ProviderInfo[];
  onSaveConfig: (config: SimpleFlowConfig) => Promise<void>;
}

export function ProviderSettings({ config, providers, onSaveConfig }: ProviderSettingsProps) {
  const { m } = useI18n();
  const [defaultCoding, setDefaultCoding] = useState(config.defaultCodingProvider);
  const [defaultDecision, setDefaultDecision] = useState(config.defaultDecisionProvider);
  const [busy, setBusy] = useState(false);

  const saveDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSaveConfig({
        ...config,
        defaultCodingProvider: defaultCoding,
        defaultDecisionProvider: defaultDecision,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sf-page-scroll">
      <div className="sf-page-container narrow">
        <div>
          <h1 className="sf-gallery-title">{m.providers.pageTitle}</h1>
          <div className="muted-text" style={{ marginTop: 4 }}>
            {m.providers.defaultsSubtitle}
          </div>
        </div>

        <form className="card" onSubmit={saveDefaults} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h3 style={{ margin: 0 }}>{m.providers.defaultsTitle}</h3>
          <div className="grid-2">
            <label>
              {m.providers.codingLabel}
              <select value={defaultCoding} onChange={(e) => setDefaultCoding(e.target.value)}>
                {providers
                  .filter((p) => p.capabilities.tier === "cli")
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} ({p.kind})
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {m.providers.decisionLabel}
              <select value={defaultDecision} onChange={(e) => setDefaultDecision(e.target.value)}>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} ({p.kind})
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button className="btn btn-sm" type="submit" disabled={busy}>
              {m.providers.saveDefaults}
            </button>
          </div>
        </form>

        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <h3 style={{ margin: 0 }}>{m.providers.registeredTitle}</h3>
          <div className="grid-2">
            {providers.map((p) => (
              <div key={p.id} className="step-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ fontSize: "0.86rem" }}>{p.id}</strong>
                  <span className="badge">
                    {p.capabilities.tier.toUpperCase()} / {p.kind}
                  </span>
                </div>
                <div className="chip-row">
                  <span className="badge">
                    {m.providers.capResume}: {p.capabilities.supportsResume ? m.providers.yes : m.providers.no}
                  </span>
                  <span className="badge">
                    {m.providers.capFork}: {p.capabilities.supportsFork ? m.providers.yes : m.providers.degrade}
                  </span>
                  <span className="badge">
                    {m.providers.capStream}: {p.capabilities.supportsStreaming ? m.providers.yes : m.providers.no}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
