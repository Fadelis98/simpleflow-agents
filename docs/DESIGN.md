# SimpleFlow — Architecture & v2 Graph DSL Design

> **Document class**: Fact (v2 Graph IR, `.sf` DSL, dual-layer SDK/CLI, and React Flow canvas contracts; architectural rationale lives in [docs/adr/README.md](adr/README.md)).
> **Responsibility**: Define Flow Graph IR, `.sf` Script DSL, dual-layer SDK/CLI primitives, pure-CLI provider contracts, and runtime state layout.
> **Maintenance**: Keep aligned with `packages/core/src/contracts/` and `packages/core/src/dsl/`; keep transient sprint status in [CONTROL.md](CONTROL.md).

> **定位**：包裹在长程 Coding Agent 循环之外的 **可编程流程图引擎 + 工程原则（Lens）注入系统**。
> 核心价值 = **元素 + 箭头有向图编排（`.sf` 脚本为唯一真源）** + **双层可编程接口（SDK / CLI 原子原语）** + **可沉淀、可内联打包共享的 `Lens` 原则卡片**。

---

## 1. 核心设计原则

1. **宏观粒度（Session-Level Wrapper）**：最小调度单元是完整的长程 Agent Session（或单次决策 LLM 调用），不微操 Coding Agent 内部的单测循环或工具调用。
2. **双核抽象（Graph Flow + Lens）**：
   - **Graph Flow（骨架）**：扁平有向图 `nodes[]`（`agent` / `synthesize` / `gate` / `check`）+ `edges[]`（`when` / `max` / `label`）。一分多箭头即并行扇出，多合一箭头即汇合屏障，带 `max` 上限的回边即有界循环。
   - **`Lens`（灵魂）**：可独立存储于 `presets/lenses/*.yaml`、`.simpleflow/lenses/*.yaml`，也可内联进 `.sf` 脚本（`lens <id> ...`）随工作流单文件分发共享。
3. **单一真源与双向同步（`.sf` Script <-> Visual Canvas）**：
   - `.sf` 紧凑文本 DSL 既是人类与 Agent 编写/分享的脚本原文，也是前端 React Flow（`@xyflow/react` + `@dagrejs/dagre`）画布 1:1 直接渲染与编辑的对象。
4. **双层可编程接口（Declarative + Imperative）**：
   - **声明式工作流**：编写 `.sf` 脚本或 TS `flow(...)` Builder 运行整张图；
   - **命令式原子原语**：Agent 脚本可直接调用 `createSimpleFlow(...)`（TS SDK）或 `simpleflow call <agent|synthesize>`（CLI）单步调度，并自动落盘为可观察 Run 与可导出 `.sf` 图。
5. **纯 CLI Coding-Agent Provider 架构（见 [ADR 0007](adr/0007-pure-cli-drivers-best-effort-readonly-and-packs.md)）**：
   - 四个真实 CLI Driver：`claude`、`codex`、`pi`、`antigravity`（`agy`）以及确定性 `mock`，统一 `none | readonly | write` 三级访问模型与存活优先超时（`timeoutMs: 0` + `idleTimeoutMs: 1_800_000`）。
   - `defaultDecisionProvider` 默认回落到 `defaultCodingProvider`，支持任意 CLI Provider 承担 `synthesize`。

---

## 2. 核心数据契约与 `.sf` DSL

### 2.1 `.sf` 编排脚本语法
```text
flow implement-review-gate "Implement -> Multi-Review -> Gate Loop"
desc "首次施工 -> 多视角只读并行审阅 -> 汇总 -> 人工 Gate -> 修订闭环"

node implement agent mode=fresh lenses=[abstraction-level-check] """
Execute the requested engineering task:
{{input.task}}
"""
node rev_arch   agent readonly lenses=[abstraction-level-check, tradeoff-over-patching] "Architecture review"
node rev_health agent readonly lenses=[long-term-health, test-value-curation] "Health & test review"
node synth      synthesize from=[rev_arch, rev_health]
node human_gate gate review=synth actions=[approve, revise_resume, revise_fresh, re_review, abort] "Triage findings"
node revise_resume agent mode=resume from=[revise_resume, implement] "Revise from previous session"

implement -> [rev_arch, rev_health]
[rev_arch, rev_health] -> synth -> human_gate
human_gate -> revise_resume when="steps.human_gate.action == 'revise_resume'" max=3 label="Resume Revise"
revise_resume -> [rev_arch, rev_health]
```

### 2.2 `Flow` 图契约（`packages/core/src/contracts/flow.ts`）
- `nodes[]`：`id`、`kind`（`agent | synthesize | gate | check`）、`provider`、`model`、`session_mode`（`fresh | resume | fork`）、`session_from`、`access`、`readonly`、`lenses`、`inject`、`output_schema`、`cmd`、`sha256`、`from`、`review_from`、`allowed_actions`、`pos`（`{ x, y }` 画布坐标）。
- `edges[]`：`id`、`from`、`to`、`when`（零 `eval` 安全表达式 `SEC001`）、`max`（单边最大触发次数）、`label`。
- `inlineLenses[]`：内嵌随 `.sf` 单文件携带的可移植 `Lens` 定义。

### 2.3 事件溯源落盘与 CLI 契约
- **Run 落盘目录**：`.simpleflow/runs/<run_id>/` 包含 `flow.sf`（运行快照）、`events.jsonl`（含 `edge.fired`、`step.*`、`gate.*`）、`state.json`（含 `GraphCursor`：`readyQueue`、`edgeFireCounts`、`nodeVisitCounts`、`totalStepsExecuted`、`executionOrder`）和 `steps/<step_id>-iter<n>/`。
- **CLI 命令**：
  - `simpleflow run (--flow <name|path> | --script <sf> | --script-stdin) [--cwd <dir>] [--input-json ...] [--inject-file <path>] [--dry-run] [--json]`
  - `simpleflow call <agent|synthesize> --prompt "..." [--mode fresh|resume|fork] [--session-id <id>] [--lenses ...] [--inject-file <path>] [--json]`
  - `simpleflow lint [path... | --all] [--json]`
  - `simpleflow list [flows|lenses|runs] [--pack <name>] [--json]`
  - `simpleflow export --flow <name|path> [--bundle-lenses] [--out <path>] [--json]`
  - `simpleflow format <path.sf> [--write] [--json]`
  - `simpleflow resume <run_id> --decision-file <gate-decision.json> [--json]`（省略 `--cwd` 时自动经 `RunLocator` 解析）
  - 退出码：`0` = `COMPLETED`，`20` = `WAITING_HUMAN`，`1` = `FAILED`/`ABORTED`。

---

## 3. 目录结构（TypeScript Monorepo）

```text
SimpleFlow/
├── presets/
│   ├── lenses/                  # 内置工程原则卡片 (*.yaml)
│   └── flows/                   # 内置图工作流脚本 (*.sf)
├── packages/
│   ├── core/                    # contracts + browser-safe dsl + graph runner + providers + store + sdk
│   ├── cli/                     # 无头 CLI：run / call / resume / inspect / export / format / validate / verify-golden
│   ├── server/                  # 本地 HTTP + SSE API 服务（含 /api/flows CRUD/parse/export 与 /api/runs）
│   └── web/                     # React + Vite + @xyflow/react + @dagrejs/dagre 双向画布/脚本工作室
└── .simpleflow/                 # 运行期数据（runs/、flows/、lenses/、config.yaml，gitignore）
```
