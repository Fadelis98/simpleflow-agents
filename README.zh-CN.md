# SimpleFlow

**面向长程 Coding Agent 的宏观会话级工作流编排引擎与可复用工程 Lens 注入系统。**

[English](README.md) | [简体中文](README.zh-CN.md) · [快速入门指南](docs/guides/getting-started.md) · [`.sf` 语法指南](docs/guides/sf-dsl.md) · [贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md)

---

## 为什么需要 SimpleFlow？

现代 Coding Agent（`claude`、`codex`、`pi`）本身已经具备很强的内部自主循环能力。**SimpleFlow 包裹在这些长程会话之外**，专门解决单一会话在结构上做不到的事情：

- **跨供应商与干净上下文审阅**：将阶段产物交接给全新、独立的会话，自由组合不同 CLI Agent（`claude`、`codex`、`pi`）与轻量决策 API（`anthropic`、`openai`、`gemini`、`deepseek`）。
- **可复用的工程经验卡片（`Lens`）**：在每次阶段交接时定向注入可沉淀的工程原则（如抽象层次检查、测试价值治理、根因与 Fail-Fast、Tradeoff 优于打补丁），并可在人工门控（Gate）时把好用的临场纠偏一键沉淀为新 Lens。
- **显式数据流与权限边界**：严格区分控制边（`->`）与只读上下文边（`~>`），节点级 `access=none|readonly|write` 在 `claude`/`codex` 上由 CLI/沙箱强制执行（`pi` 的 `readonly` 为提示级 best-effort），并通过跨轮 `gateHistory` 防止多轮审阅发散（Review Creep）。
- **双交互界面（无头 CLI + 可视化 Studio）**：既可由脚本或前端 Coding Agent 无头调用（配套 `SKILL.md`），也可通过本地多项目控制面与 React Flow 画布实时观察流式动作、勾选裁决 Human Gate。

```sf
# 精简示例（完整 3 视角只读模板见 presets/flows/diff-review-gate.sf）
flow diff-review-gate "Read-Only Multi-Lens Diff Review -> Gate"

node rev_arch   agent readonly lenses=[abstraction-level-check, tradeoff-over-patching] "Review target changes for architectural defects."
node rev_health agent readonly lenses=[long-term-health, test-value-curation]          "Review target changes for maintainability and test value."
node synth      synthesize from=[rev_arch, rev_health]                                 "Deduplicate findings into actionable/tradeoffs/scopeRisks."
node human_gate gate review=synth actions=[approve, re_review, abort]                  "Triage findings and decide next step."

[rev_arch, rev_health] -> synth -> human_gate
human_gate -> [rev_arch, rev_health] when="steps.human_gate.action == 're_review'" max=2
human_gate ~> [rev_arch, rev_health, synth]
```

---

## 快速安装

支持平台：**Linux** 与 **macOS**（Windows 请使用 **WSL**）。运行仅需 **Node.js 22+**（`>= 22.14.0`）。

### 方式 A：下载预构建 Release 压缩包（免 `pnpm` 与编译）

从 [GitHub Releases](https://github.com/Fadelis98/simpleflow-agents/releases) 下载 `simpleflow-v0.1.0.tar.gz`，解压到固定目录（如 `~/.local/share/simpleflow`）并安装入口：

```bash
tar -xzf simpleflow-v0.1.0.tar.gz -C ~/.local/share/
cd ~/.local/share/simpleflow-v0.1.0
./install.sh
```

### 方式 B：从源码构建安装

需要 `pnpm`（或先执行 `corepack enable`）。注意源码安装生成的入口会指向当前仓库目录，请勿随意移动 clone 目录：

```bash
git clone https://github.com/Fadelis98/simpleflow-agents.git
cd simpleflow-agents
./scripts/install.sh
```

两种方式都会在 `~/.local/bin` 安装受管理的 `simpleflow` 和 `simpleflow-server` 入口（支持 `--bin-dir <目录>` 指定位置，或 `--uninstall` 安全卸载）。

> 如果暂不想安装全局命令，可执行 `pnpm install --frozen-lockfile && pnpm run build`，随后用 `node packages/cli/dist/index.js <command>` 运行。

---

## 三种上手路径

### 1. 60 秒零 Key 体验（Mock 模式）

开箱默认使用确定性 `mock` Provider，无需任何 API Key 即可完整体验 `run -> Human Gate -> resume` 闭环与可视化 Studio：

```bash
# 使用 mock 模式运行只读多视角审阅流
simpleflow run --flow diff-review-gate --input-json '{"task":"Smoke test SimpleFlow"}'

# 启动本地可视化 Studio 与多项目控制面
simpleflow ui --open
# 自动打开 http://127.0.0.1:4310（同时托管 React Flow 前端与 HTTP/SSE API）
```

### 2. 接入本机真实 Coding Agent（`claude` / `codex` / `pi`）

```bash
# 1. 一键检测本机 Agent CLI、API Key 环境变量、预设与 Studio 状态
simpleflow doctor

# 2. 按检测结果生成全局配置 (~/.simpleflow/config.yaml)
simpleflow init --global

# 3. 在任意真实仓库中先跑一次纯只读、零改码风险的多视角审阅
cd /path/to/your-repo
simpleflow run --flow diff-review-gate --input-json '{"task":"Review current branch changes"}'
```

当工作流停在 `gate` 节点时，`simpleflow run` 会以退出码 **`20`**（`WAITING_HUMAN`）暂停。你可以直接在 **Web Studio**（`simpleflow ui`）中勾选裁决，或通过 CLI 恢复：

```bash
simpleflow resume <run_id> --decision-json '{"action":"approve","humanNote":"LGTM"}'
```

### 3. 安装为 Agent 编排 Skill（对话式驱动 SimpleFlow）

仓库内置 [skills/simpleflow-orchestrator/SKILL.md](skills/simpleflow-orchestrator/SKILL.md)，安装后你可以直接用自然语言让 Claude Code / Codex 等日常主力 Agent 帮你编写 `.sf` 工作流、无头启动与监控进度，并在每个 Human Gate 停下来交给你拍板（绝不自批）：

```bash
# 默认按需模式（on-demand，非侵入）：仅在你明确要求使用 SimpleFlow 时触发，不影响日常单 Agent 交互
simpleflow skill install --target claude

# 主动编排模式（proactive）：遇到多阶段复杂编排、跨厂商审阅或调度外部 Agent 时主动接管
simpleflow skill install --target claude --mode proactive --force

# 或安装到 Codex (~/.codex/skills/...) / 项目级 .agents/skills/
simpleflow skill install --target codex
simpleflow skill install --target agents --project
```

---

## 内置预设资产

### 预设工作流样板（`presets/flows/`）

3 个正交基础原语 + 2 个派生场景复合流（可用 `simpleflow export --flow <id>` 直接查看任意预设源码）：

| Flow ID | 类别与权限 | 适用场景 |
| :--- | :--- | :--- |
| `diff-review-gate` | **原语 A**（纯只读入门） | 审阅已有改动/Diff：3 视角并行审阅 -> 三分桶去噪汇总 -> 人工 Gate（`approve` / `re_review` / `abort`） |
| `investigate-decide-gate` | **原语 B**（纯只读·跨厂商） | 未知问题调研与选型：中性 `frame` 盘点 -> `frame ~>` 分发跨厂商（`claude` + `codex`）多视角评议 -> 方案裁决门 |
| `implement-review-gate` | **原语 C**（施工自动收敛） | 明确规格交付：实现 -> 三视角审阅 -> `MINOR_FIX` 有界自动修复 + `probe` 快检循环 -> 人工验收与修订闭环 |
| `issue-to-delivery` | **复合 B + C**（跨厂商） | 端到端 Issue 处理：调研裁决 -> 范围门 -> `mode=fork` 授权施工 -> 跨厂商复审 -> 收口门 |
| `pr-convergence-fix` | **复合 A + 按需写回** | 在途 PR 收敛审查：先跨厂商只读审阅 -> 分拣门 -> 仅对人类勾选项触发定向修补 + `probe` 复查 |

### 内置工程 Lens（`presets/lenses/`）

内置 10 张经过真实项目打磨的通用 Lens（运行 `simpleflow list lenses` 查看全部）：
`abstraction-level-check`、`contract-drift-and-boundary-check`、`long-term-health`、`mechanism-over-prompt`、`merge-closure-audit`、`root-cause-and-fail-fast`、`signal-and-impact-calibration`、`spec-completeness-audit`、`test-value-curation`、`tradeoff-over-patching`。

配置与资产遵循三层覆盖优先级（**内置预设 < `~/.simpleflow` 用户全局 < `<repo>/.simpleflow` 项目级**），支持跨多个仓库统一复用。

---

## 文档导航

- **使用指南**
  - [快速入门指南（英文）](docs/guides/getting-started.md) — 安装、Provider 配置、首轮审阅、Gate 裁决与多项目工作台
  - [`.sf` 工作流 DSL 参考（英文）](docs/guides/sf-dsl.md) — 节点类型、`->` 与 `~>` 边语义、`access` 权限、会话模式与模板变量
  - [前端 Agent Skill](skills/simpleflow-orchestrator/SKILL.md) — Agent 驱动编排标准作业程序
- **架构与贡献**
  - [贡献指南](CONTRIBUTING.md) — 开发环境、架构检查与统一验证门控
  - [安全策略](SECURITY.md) — Fail-Closed 权限隔离机制与凭据管理说明
  - [更新日志](CHANGELOG.md) — 版本发布记录
  - [架构设计](docs/DESIGN.md) 与 [ADR 架构决策记录](docs/adr/README.md)

## 开源协议

[MIT](LICENSE)
