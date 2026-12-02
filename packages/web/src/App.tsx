import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Flow,
  GateDecision,
  Lens,
  RunEvent,
  RunState,
  SimpleFlowConfig,
  WorkspaceRecord,
} from "@simpleflow/core/contracts";
import {
  deleteFlow,
  deleteLens,
  fetchConfig,
  fetchFlows,
  fetchHealth,
  fetchLenses,
  fetchRunDetail,
  fetchRuns,
  fetchRunsDetailed,
  fetchWorkspaces,
  forkRunFromStep,
  registerWorkspaceApi,
  saveFlow,
  saveLens,
  startFlowRun,
  submitGateDecision,
  subscribeRunStream,
  updateConfig,
  updateFlow,
  updateLens,
  type AggregatedRunState,
  type ProviderInfo,
} from "./api/client.js";
import { FlowStudio } from "./components/FlowStudio.js";
import { LensGallery } from "./components/LensGallery.js";
import { ProviderSettings } from "./components/ProviderSettings.js";
import { RunsDrawer } from "./components/RunsDrawer.js";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher.js";
import { useI18n } from "./i18n/index.js";
import { useTheme } from "./theme/index.js";

type ActiveTab = "canvas" | "lenses" | "providers";

export function App() {
  const { locale, setLocale, m } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [tab, setTab] = useState<ActiveTab>("canvas");
  const [showRunsDrawer, setShowRunsDrawer] = useState(false);
  const [requestedFlowId, setRequestedFlowId] = useState<string | null>(null);

  const [cwd, setCwd] = useState(".");
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const activeWorkspaceIdRef = useRef<string | null>(null);
  activeWorkspaceIdRef.current = activeWorkspaceId;
  const [flows, setFlows] = useState<Flow[]>([]);
  const [lenses, setLenses] = useState<Lens[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [config, setConfig] = useState<SimpleFlowConfig>({
    defaultCodingProvider: "mock",
    defaultDecisionProvider: "mock",
    providers: {},
  });
  const [runs, setRuns] = useState<AggregatedRunState[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeState, setActiveState] = useState<RunState | null>(null);
  const [activeEvents, setActiveEvents] = useState<RunEvent[]>([]);
  const [activeRunFlow, setActiveRunFlow] = useState<Flow | undefined>(undefined);
  const [activeRunScript, setActiveRunScript] = useState<string | undefined>(undefined);
  const highWaterOffsetRef = useRef<number>(0);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshCatalog = useCallback(async (wsId?: string) => {
    const wsRes = await fetchWorkspaces();
    const targetWsId = wsId ?? activeWorkspaceId ?? wsRes.defaultWorkspaceId;
    setWorkspaces(wsRes.workspaces);
    setActiveWorkspaceId(targetWsId);
    const [health, flowList, lensList, cfgRes, runRes] = await Promise.all([
      fetchHealth(targetWsId),
      fetchFlows(targetWsId),
      fetchLenses(targetWsId),
      fetchConfig(targetWsId),
      fetchRunsDetailed({ scope: "all", workspaceId: targetWsId }),
    ]);
    setCwd(health.cwd);
    setFlows(flowList);
    setLenses(lensList);
    setProviders(cfgRes.providers);
    setConfig(cfgRes.config);
    setRuns(runRes.runs);
    const registryWarnings = [...(wsRes.warnings ?? []), ...runRes.warnings];
    if (registryWarnings.length > 0) {
      setError(`Registry warning: ${registryWarnings[0]}${registryWarnings.length > 1 ? ` (+${registryWarnings.length - 1} more)` : ""}`);
    }
    setCatalogLoaded(true);
  }, [activeWorkspaceId]);

  useEffect(() => {
    refreshCatalog().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err));
      setCatalogLoaded(true);
    });
  }, [refreshCatalog]);

  const loadRunSnapshot = useCallback(async (runId: string) => fetchRunDetail(runId), []);

  useEffect(() => {
    if (!activeRunId) return;
    let cancelled = false;
    highWaterOffsetRef.current = 0;

    const timer = setTimeout(() => {
      loadRunSnapshot(activeRunId)
        .then((detail) => {
          if (cancelled) return;
          setActiveState(detail.state);
          if ((detail.nextEventOffset ?? 0) >= highWaterOffsetRef.current) {
            highWaterOffsetRef.current = detail.nextEventOffset ?? 0;
            setActiveEvents(detail.events);
          }
          setActiveRunFlow(detail.flow);
          setActiveRunScript(detail.rawScript);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        });
    }, 60);

    const unsubscribe = subscribeRunStream(activeRunId, (evt, eventOffset) => {
      if (cancelled) return;
      if (eventOffset !== undefined) {
        if (eventOffset <= highWaterOffsetRef.current) return;
        highWaterOffsetRef.current = eventOffset;
      }
      setActiveEvents((prev) => [...prev, evt]);
      if (
        evt.type === "step.started" ||
        evt.type === "step.completed" ||
        evt.type === "step.failed" ||
        evt.type === "step.skipped" ||
        evt.type === "run.retried" ||
        evt.type === "edge.fired" ||
        evt.type === "gate.waiting" ||
        evt.type === "gate.resolved" ||
        evt.type === "run.completed" ||
        evt.type === "run.failed" ||
        evt.type === "run.aborted"
      ) {
        loadRunSnapshot(activeRunId)
          .then((detail) => {
            if (cancelled) return;
            setActiveState(detail.state);
            if ((detail.nextEventOffset ?? 0) > highWaterOffsetRef.current) {
              highWaterOffsetRef.current = detail.nextEventOffset ?? 0;
              setActiveEvents(detail.events);
            }
            setActiveRunFlow(detail.flow);
            setActiveRunScript(detail.rawScript);
          })
          .catch(() => {});
        const wsId = activeWorkspaceIdRef.current ?? undefined;
        fetchRuns({ scope: "all", workspaceId: wsId })
          .then((list) => {
            if (!cancelled) setRuns(list);
          })
          .catch(() => {});
      }
      if (evt.type === "lens.saved") {
        fetchLenses(activeWorkspaceIdRef.current ?? undefined)
          .then((list) => {
            if (!cancelled) setLenses(list);
          })
          .catch(() => {});
      }
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [activeRunId, loadRunSnapshot]);

  const selectRun = (runId: string) => {
    if (runId === activeRunId) {
      setTab("canvas");
      loadRunSnapshot(runId)
        .then((detail) => {
          setActiveState(detail.state);
          setActiveEvents(detail.events);
          setActiveRunFlow(detail.flow);
          setActiveRunScript(detail.rawScript);
        })
        .catch(() => {});
      return;
    }
    setActiveState(null);
    setActiveEvents([]);
    setActiveRunFlow(undefined);
    setActiveRunScript(undefined);
    setActiveRunId(runId);
    setTab("canvas");
  };

  const exitRunMode = () => {
    setActiveRunId(null);
    setActiveState(null);
    setActiveEvents([]);
    setActiveRunFlow(undefined);
    setActiveRunScript(undefined);
  };

  const handleLaunch = async (payload: Parameters<typeof startFlowRun>[0]) => {
    setError(null);
    try {
      const { runId } = await startFlowRun({ ...payload, workspaceId: activeWorkspaceId ?? undefined });
      selectRun(runId);
      setRuns(await fetchRuns({ scope: "all", workspaceId: activeWorkspaceId ?? undefined }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGateDecision = async (decision: GateDecision) => {
    if (!activeRunId) return;
    setError(null);
    try {
      await submitGateDecision(activeRunId, decision);
      const detail = await loadRunSnapshot(activeRunId);
      setActiveState(detail.state);
      setActiveEvents(detail.events);
      setActiveRunFlow(detail.flow);
      setActiveRunScript(detail.rawScript);
      setLenses(await fetchLenses(activeWorkspaceId ?? undefined));
      setRuns(await fetchRuns({ scope: "all", workspaceId: activeWorkspaceId ?? undefined }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFork = async (stepId: string) => {
    if (!activeRunId) return;
    setError(null);
    try {
      const { runId } = await forkRunFromStep(activeRunId, stepId);
      selectRun(runId);
      setRuns(await fetchRuns({ scope: "all", workspaceId: activeWorkspaceId ?? undefined }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveLens = async (lens: Omit<Lens, "source" | "filePath">, isUpdate: boolean) => {
    setError(null);
    const wsId = activeWorkspaceId ?? undefined;
    const wsOpts = wsId ? { workspaceId: wsId } : undefined;
    try {
      if (isUpdate) await updateLens(lens.id, lens, wsOpts);
      else await saveLens(lens, wsOpts);
      setLenses(await fetchLenses(wsId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  const handleDeleteLens = async (id: string) => {
    setError(null);
    const wsId = activeWorkspaceId ?? undefined;
    try {
      await deleteLens(id, wsId ? { workspaceId: wsId } : undefined);
      setLenses(await fetchLenses(wsId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const waitingGatesCount = runs.filter((r) => r.status === "WAITING_HUMAN").length;

  return (
    <div className="sf-app">
      <header className="sf-topbar">
        <div className="sf-topbar-left">
          <div className="sf-brand">
            <span className="sf-brand-mark">SF</span>
            <span>SimpleFlow</span>
          </div>

          <nav className="sf-nav" aria-label="Primary">
            <button
              type="button"
              className={`sf-nav-btn ${tab === "canvas" ? "active" : ""}`}
              onClick={() => setTab("canvas")}
            >
              {m.tabs.canvas}
            </button>
            <button
              type="button"
              className={`sf-nav-btn ${tab === "lenses" ? "active" : ""}`}
              onClick={() => setTab("lenses")}
            >
              {m.tabs.lenses}
              <span className="sf-nav-count">{lenses.length}</span>
            </button>
            <button
              type="button"
              className={`sf-nav-btn ${tab === "providers" ? "active" : ""}`}
              onClick={() => setTab("providers")}
            >
              {m.tabs.providers}
            </button>
          </nav>
        </div>

        <div className="sf-topbar-right">
          <button
            type="button"
            className={`sf-icon-btn ${showRunsDrawer || activeRunId ? "active" : ""}`}
            onClick={() => setShowRunsDrawer(true)}
          >
            {waitingGatesCount > 0 && <span className="sf-pulse-dot" />}
            <span>{m.tabs.runs}</span>
            <span className="sf-nav-count">{runs.length}</span>
          </button>

          <WorkspaceSwitcher
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            fallbackCwd={cwd}
            onSelectWorkspace={(nextId) => {
              setActiveWorkspaceId(nextId);
              void refreshCatalog(nextId);
            }}
            onRegisterWorkspace={async (path) => {
              setError(null);
              try {
                const ws = await registerWorkspaceApi(path);
                setActiveWorkspaceId(ws.id);
                await refreshCatalog(ws.id);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          />

          <button
            type="button"
            className="sf-icon-btn"
            onClick={toggleTheme}
            title={theme === "light" ? m.theme.switchToDark : m.theme.switchToLight}
            aria-label={theme === "light" ? m.theme.switchToDark : m.theme.switchToLight}
          >
            {theme === "light" ? "☀" : "☾"}
          </button>

          <button
            type="button"
            className="sf-icon-btn"
            onClick={() => setLocale(locale === "zh-CN" ? "en" : "zh-CN")}
          >
            {locale === "zh-CN" ? "中文" : "EN"}
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner sf-global-error">
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setError(null)}>
            ✕
          </button>
        </div>
      )}

      <main className="sf-main">
        {tab === "canvas" && catalogLoaded && (
          <FlowStudio
            flows={flows}
            lenses={lenses}
            providers={providers}
            activeWorkspaceId={activeWorkspaceId ?? undefined}
            defaultCwd={cwd}
            defaultCodingProvider={config.defaultCodingProvider}
            defaultDecisionProvider={config.defaultDecisionProvider}
            requestedFlowId={requestedFlowId}
            onClearRequestedFlow={() => setRequestedFlowId(null)}
            activeRun={
              activeRunId
                ? {
                    runId: activeRunId,
                    state: activeState,
                    events: activeEvents,
                    flow: activeRunFlow,
                    rawScript: activeRunScript,
                  }
                : null
            }
            onExitRunMode={exitRunMode}
            onLaunch={handleLaunch}
            onGateDecision={handleGateDecision}
            onForkFromStep={handleFork}
            onSaveFlow={async ({ script, existingUserFlowId }) => {
              setError(null);
              const wsId = activeWorkspaceId ?? undefined;
              const wsOpts = wsId ? { workspaceId: wsId } : undefined;
              try {
                const res = existingUserFlowId
                  ? await updateFlow(existingUserFlowId, { script }, wsOpts)
                  : await saveFlow({ script }, wsOpts);
                setFlows(await fetchFlows(wsId));
                return res.flow;
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
                throw err;
              }
            }}
            onDeleteFlow={async (id) => {
              setError(null);
              const wsId = activeWorkspaceId ?? undefined;
              try {
                await deleteFlow(id, wsId ? { workspaceId: wsId } : undefined);
                setFlows(await fetchFlows(wsId));
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
            onSaveLens={handleSaveLens}
            onDeleteLens={handleDeleteLens}
            onOpenGallery={() => setTab("lenses")}
          />
        )}

        {tab === "lenses" && (
          <LensGallery
            lenses={lenses}
            flows={flows}
            onSaveLens={handleSaveLens}
            onDeleteLens={handleDeleteLens}
            onOpenFlowInCanvas={(flowId) => {
              exitRunMode();
              setRequestedFlowId(flowId);
              setTab("canvas");
            }}
          />
        )}

        {tab === "providers" && (
          <ProviderSettings
            key={JSON.stringify(config)}
            config={config}
            providers={providers}
            onSaveConfig={async (next) => {
              setError(null);
              const wsOpts = activeWorkspaceId ? { workspaceId: activeWorkspaceId } : undefined;
              try {
                const updated = await updateConfig(next, wsOpts);
                setConfig(updated.config);
                setProviders(updated.providers);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          />
        )}
      </main>

      {showRunsDrawer && (
        <RunsDrawer
          runs={runs}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          activeRunId={activeRunId}
          onSelectRun={selectRun}
          onNewRun={() => {
            exitRunMode();
            setTab("canvas");
          }}
          onClose={() => setShowRunsDrawer(false)}
        />
      )}
    </div>
  );
}
