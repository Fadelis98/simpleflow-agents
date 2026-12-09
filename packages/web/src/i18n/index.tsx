import { createContext, useContext, useState, type ReactNode } from "react";
import type { Lens, RunEvent } from "@simpleflow/core/contracts";
import { en } from "./en.js";
import { zhCN, type Messages } from "./zhCN.js";

export type Locale = "zh-CN" | "en";

type LocalizableLens = Pick<Lens, "name" | "description" | "i18n">;

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  m: Messages;
  flowTitle: (id: string, fallback: string) => string;
  stepTitle: (id: string, explicitName?: string) => string;
  conditionTitle: (expr: string) => string;
  lensName: (lens: LocalizableLens) => string;
  lensDesc: (lens: LocalizableLens) => string;
  formatEvent: (evt: RunEvent) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem("simpleflow.locale");
    if (saved === "zh-CN" || saved === "en") return saved;
  } catch {
    // ignore storage errors
  }
  return "zh-CN";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = (next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem("simpleflow.locale", next);
    } catch {
      // ignore storage errors
    }
  };

  const m = locale === "zh-CN" ? zhCN : en;

  const flowTitle = (id: string, fallback: string): string => {
    if (locale === "zh-CN" && m.knownFlows[id]) return m.knownFlows[id]!;
    return fallback;
  };

  const stepTitle = (id: string, explicitName?: string): string => {
    if (explicitName) return explicitName;
    if (locale === "zh-CN" && m.knownSteps[id]) return m.knownSteps[id]!;
    return id;
  };

  const conditionTitle = (expr: string): string => {
    if (locale === "zh-CN" && m.knownConditions[expr]) return m.knownConditions[expr]!;
    return expr;
  };

  const lensName = (lens: LocalizableLens): string => lens.i18n?.[locale]?.name ?? lens.name;
  const lensDesc = (lens: LocalizableLens): string => lens.i18n?.[locale]?.description ?? lens.description;

  const formatEvent = (evt: RunEvent): string => {
    const time = evt.ts.slice(11, 19);
    const isZh = locale === "zh-CN";
    switch (evt.type) {
      case "run.started":
        return isZh
          ? `[${time}] 流程启动 · ${evt.flowId} (${evt.cwd})`
          : `[${time}] RUN STARTED flow=${evt.flowId} cwd=${evt.cwd}`;
      case "step.started": {
        const target = evt.branchId ? `${evt.stepId}.${evt.branchId}` : evt.stepId;
        const meta = [evt.stepType, evt.provider, evt.iteration ? `#${evt.iteration}` : null]
          .filter(Boolean)
          .join(", ");
        return isZh ? `[${time}] 节点开始 · ${target} (${meta})` : `[${time}] STEP START ${target} (${meta})`;
      }
      case "step.stream": {
        const target = evt.branchId ? `${evt.stepId}.${evt.branchId}` : evt.stepId;
        return `[${time}] ${target}: ${evt.chunk.trimEnd()}`;
      }
      case "step.completed": {
        const flags = [
          evt.ok === false
            ? isZh
              ? `[检查未通过 exit ${evt.exitCode ?? 1}]`
              : `[CHECK FAIL exit ${evt.exitCode ?? 1}]`
            : evt.ok === true
              ? isZh
                ? `[检查通过 exit ${evt.exitCode ?? 0}]`
                : `[CHECK PASS exit ${evt.exitCode ?? 0}]`
              : "",
          evt.degradedFromFork ? (isZh ? "[分叉降级]" : "[FORK->FRESH]") : "",
        ]
          .filter(Boolean)
          .join(" ");
        return isZh
          ? `[${time}] 节点完成 · ${evt.stepId} ${flags}`.trim()
          : `[${time}] STEP DONE ${evt.stepId} ${flags}`.trim();
      }
      case "step.skipped":
        return isZh
          ? `[${time}] 节点跳过 · ${evt.stepId} (${evt.reason})`
          : `[${time}] STEP SKIP ${evt.stepId}: ${evt.reason}`;
      case "step.failed":
        return isZh
          ? `[${time}] 节点失败 · ${evt.stepId}: ${evt.error}`
          : `[${time}] STEP FAILED ${evt.stepId}: ${evt.error}`;
      case "run.retried":
        return isZh
          ? `[${time}] 断点续跑 · mode=${evt.mode} 重跑=[${evt.stepIds.join(", ")}] 复用=[${evt.reusedStepIds.join(", ")}]`
          : `[${time}] RUN RETRIED mode=${evt.mode} steps=[${evt.stepIds.join(", ")}] reused=[${evt.reusedStepIds.join(", ")}]`;
      case "edge.fired":
        return isZh
          ? `[${time}] 流转触发 · ${evt.from} -> ${evt.to}`
          : `[${time}] EDGE FIRED ${evt.from} -> ${evt.to}`;
      case "gate.waiting":
        return isZh
          ? `[${time}] 等待人工裁决 · ${evt.stepId} (第 ${evt.iteration ?? 1} 轮)`
          : `[${time}] GATE WAITING ${evt.stepId} (iter=${evt.iteration ?? 1})`;
      case "gate.resolved": {
        const actionLabels = m.gateAction as Record<string, string>;
        const label = actionLabels[evt.decision.action] ?? evt.decision.action;
        return isZh
          ? `[${time}] 人工裁决完成 · ${evt.stepId} -> ${label}`
          : `[${time}] GATE RESOLVED ${evt.stepId}: action=${evt.decision.action}`;
      }
      case "lens.saved":
        return isZh
          ? `[${time}] 已沉淀透镜 · ${evt.lensId} -> ${evt.filePath}`
          : `[${time}] LENS SAVED ${evt.lensId} -> ${evt.filePath}`;
      case "run.completed":
        return isZh ? `[${time}] 流程全部完成` : `[${time}] RUN COMPLETED`;
      case "run.failed":
        return isZh ? `[${time}] 流程异常失败 · ${evt.error}` : `[${time}] RUN FAILED: ${evt.error}`;
      case "run.aborted":
        return isZh ? `[${time}] 流程已中止于 ${evt.stepId}` : `[${time}] RUN ABORTED at ${evt.stepId}`;
    }
  };

  return (
    <I18nContext.Provider value={{ locale, setLocale, m, flowTitle, stepTitle, conditionTitle, lensName, lensDesc, formatEvent }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used within I18nProvider");
  return ctx;
}
