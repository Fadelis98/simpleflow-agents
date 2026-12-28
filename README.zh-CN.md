# SimpleFlow

**面向长程 Coding Agent 的宏观会话级工作流编排引擎与可复用工程 Lens 注入系统。**

[English](README.md) | [简体中文](README.zh-CN.md) · [快速入门指南](docs/guides/getting-started.md) · [`.sf` 语法指南](docs/guides/sf-dsl.md) · [贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md)

---

## 为什么需要 SimpleFlow？

现代 Coding Agent（`claude`、`codex`、`pi`、`antigravity`、`dsh`、`qwen`）本身已经具备很强的内部自主循环能力。**SimpleFlow 包裹在这些长程会话之外**，专门解决单一会话在结构上做不到的事情：

- **跨供应商与干净上下文审阅**：将阶段产物交接给全新、独立的会话，自由组合纯 CLI Coding Agent Provider（`claude`、`codex`、`pi`、`antigravity`、`dsh`、`qwen` 以及确定性 `mock`），并支持零工具（`access=none`）汇总决策。
- **可复用的工程经验卡片（`Lens`）**：在每次阶段交接时定向注入可沉淀的工程原则（如抽象层次检查、测试价值治理、根因与 Fail-Fast、Tradeoff 优于打补丁），并可在人工门控（Gate）时把好用的临场纠偏一键沉淀为新 Lens。
- **显式数据流与权限边界**：严格区分控制边（`->`）与只读上下文边（`~>`），节点级 `access=none|readonly|write` 在 `codex` 上由 OS 沙箱强制只读、在 `claude`/`dsh`/`qwen` 上强制零工具 `none`、在 `claude`/`pi`/`antigravity`/`dsh`/`qwen` 上通过 CLI 工具/权限参数与只读约束执行，并通过跨轮 `gateHistory` 防止多轮审阅发散（Review Creep）。
- **双交互界面（无头 CLI + 可视化 Studio）**：既可由脚本或前端 Coding Agent 无头调用（配套 `SKILL.md`），也可通过本地多项目控制面与 React Flow 画布实时观察流式动作、勾选裁决 Human Gate。

```sf
# 精简示例（完整 3 视角只读模板见 presets/flows/diff-review-gate.sf）
flow diff-review-gate "Read-Only Multi-Lens Diff Review -> Gate"

node rev_arch        agent readonly lenses=[abstraction-level-check, long-term-health] "Review target changes for architectural boundaries."
node rev_reliability agent readonly lenses=[root-cause-and-fail-fast, test-value-curation] "Review target changes for reliability and test value."
node synth           synthesize from=[rev_arch, rev_reliability] access=none "Deduplicate findings into actionable/tradeoffs/scopeRisks."
node human_gate      gate review=synth actions=[approve, re_review, abort] "Triage findings and decide next step."

[rev_arch, rev_reliability] -> synth -> human_gate
human_gate -> [rev_arch, rev_reliability] when="steps.human_gate.action == 're_review'" max=2
human_gate ~> [rev_arch, rev_reliability, synth]
```

---

## 快速安装

支持平台：**Linux** 与 **macOS**（Windows 请使用 **WSL**）。运行仅需 **Node.js 22+**（`>= 22.14.0`）。

### 方式 A：下载预构建 Release 压缩包（免 `pnpm` 与编译）

从 [GitHub Releases](https://github.com/Fadelis98/simpleflow-agents/releases) 下载 `simpleflow-v0.3.0.tar.gz`，解压到固定目录（如 `~/.local/share/simpleflow`）并安装入口：

```bash
tar -xzf simpleflow-v0.3.0.tar.gz -C ~/.local/share/
cd ~/.local/share/simpleflow-v0.3.0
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

### 2. 接入本机真实 Coding Agent（`claude` / `codex` / `pi` / `antigravity` / `dsh` / `qwen`）

```bash
# 1. 一键检测本机 Agent CLI（claude/codex/pi/agy/dsh/qwen）、预设与 Studio 状态
simpleflow doctor

# 2. 按检测结果生成全局配置 (~/.simpleflow/config.yaml)
simpleflow init --global

# 3. 在任意真实仓库中先跑一次纯只读、零改码风险的多视角审阅
cd /path/to/your-repo
simpleflow run --flow diff-review-gate --input-json '{"task":"Review current branch changes"}'
```

> 使用 DeepSeek 默认 Harness **`dsh`**（`@deepseek-ai/dsh`，需 Node `>= 24.22.3`）时，无头模式默认直接读取环境变量 `DEEPSEEK_API_KEY`（可选 `DEEPSEEK_BASE_URL`），也可通过 `extraArgs: ["--patch", "<gateway.yml>"]` 与 `model: "<provider>/<model>"` 接入 OpenAI-compatible 内网网关；详见 [快速入门指南](docs/guides/getting-started.md#2-configure-providers-doctor--init)。

当工作流停在 `gate` 节点时，`simpleflow run` 会以退出码 **`20`**（`WAITING_HUMAN`）暂停。你可以直接在 **Web Studio**（`simpleflow ui`）中勾选裁决，或通过 CLI 恢复：

```bash
simpleflow resume <run_id> --decision-json '{"action":"approve","humanNote":"LGTM"}'
```

### 3. 安装为 Agent 编排 Skill（对话式驱动 SimpleFlow）

仓库内置 [skills/simpleflow-orchestrator/SKILL.md](skills/simpleflow-orchestrator/SKILL.md)，安装后你可以直接用自然语言让 Claude Code / Codex / Antigravity（`agy`）等日常主力 Agent 帮你编写 `.sf` 工作流、无头启动与监控进度，并在每个 Human Gate 停下来交给你拍板（绝不自批）：

```bash
# 默认按需模式（on-demand，非侵入）：仅在你明确要求使用 SimpleFlow 时触发，不影响日常单 Agent 交互
simpleflow skill install --target claude

# 主动编排模式（proactive）：遇到多阶段复杂编排、跨厂商审阅或调度外部 Agent 时主动接管
simpleflow skill install --target claude --mode proactive --force

# 或安装到 Antigravity (~/.gemini/config/skills/...，别名 agy) / Codex (~/.codex/skills/...) / 项目级 .agents/skills/
simpleflow skill install --target antigravity
simpleflow skill install --target codex
simpleflow skill install --target agents --project
```

---

## 内置预设资产

### 预设工作流样板（`presets/flows/`）

10 套按**三层调用范式**组织的最佳实践样板（可按本机已安装 CLI 调整 `provider=` 与 `check` 命令；可用 `simpleflow export --flow <id>` 查看任意预设源码）：

| 层级 | Flow ID | Provider 组合 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **Tier 1：无头审阅（`exit 0`）** | `pr-cross-vendor-review` | `antigravity + codex + claude` | 三厂商独立只读 PR 审阅（高风险轴有意重叠）-> 零工具汇总 |
| **Tier 1：无头审阅（`exit 0`）** | `pr-deep-review-with-elevation` | 默认 Provider | 4 路正交运行时只读视角 -> 只读架构升维与防补丁堆叠（`arch_elevation`）-> 零工具汇总 |
| **Tier 1：无头审阅（`exit 0`）** | `pr-delta-reverify` | `codex + claude` | 2 路只读增量复验：逐项核验阻塞关闭与增量零回归 -> 汇总 |
| **Tier 1：无头审阅（`exit 0`）** | `doc-design-review` | `antigravity + codex -> claude` | 2+1 非代码文档/RFC/架构草稿/Skill/工作流跨厂商审阅 |
| **Tier 1：无头审阅（`exit 0`）** | `headless-diff-review` | 默认 Provider | 单 CLI / `mock` 开箱即用的 3 视角无头只读审阅（无门控，直接以 `0` 退出） |
| **Tier 2：无头自治收敛（`exit 0`）** | `autonomous-deliver-converge` | `antigravity + codex + claude` | 实现 -> 确定性 `check` 修复循环 -> 三厂商审阅 -> 有界自动修复 -> 显式收口状态报告 |
| **Tier 3：人工决策门（`exit 20`）** | `diff-review-gate` | 默认 Provider | **原语 A**：3 视角并行只读审阅 -> 零工具汇总 -> 人工 Gate（`approve` / `re_review` / `abort`） |
| **Tier 3：人工决策门（`exit 20`）** | `investigate-decide-gate` | `antigravity + codex + claude` | **原语 B**：中性 `frame` 盘点 -> 三厂商多视角评议 -> 方案裁决门 |
| **Tier 3：人工决策门（`exit 20`）** | `check-fix-review-gate` | 默认 Provider | **原语 C 旗舰**：实现 -> 确定性 `check` 修复循环 -> 3 视角洁净室审阅 -> 人工门与增量修订 |
| **Tier 3：人工决策门（`exit 20`）** | `pr-convergence-fix` | `antigravity + codex + claude` | **先只读后按需写回**：三厂商 PR 收敛审查 -> 分拣门 -> 仅对勾选项触发定向残余修补 -> 复审 |

### 内置工程 Lens（`presets/lenses/`）

内置 19 张分 4 组组织的通用工程 Lens（英文权威提示词 + `zh-CN` 元数据；运行 `simpleflow list lenses` 查看全部）：
- **架构、设计与边界（6）**：`abstraction-level-check`、`contract-drift-and-boundary-check`、`mechanism-over-prompt`、`long-term-health`、`premise-and-overfitting-check`、`architectural-elevation-and-anti-patch-stacking`
- **可靠性、验证与证据（6）**：`root-cause-and-fail-fast`、`spec-completeness-audit`、`test-value-curation`、`evidence-and-provenance-honesty`、`observable-verification-and-negative-control`、`runtime-perspective-and-wiring-audit`
- **治理、克制与收敛（5）**：`trust-boundary-and-restraint`、`merge-closure-audit`、`delta-closure-discipline`、`rollout-cutover-and-reversibility`、`reader-perspective-and-clean-room-docs`
- **汇总与裁决校准（2）**：`tradeoff-over-patching`、`signal-and-impact-calibration`

### 官方示例目录包（`examples/packs/release-readiness-audit/`）

查看 [Release Readiness Audit 示例包](examples/packs/release-readiness-audit/README.md)，完整演示**首尾确定性 `check` 夹心模式**（前置 `preflight_facts.py` 确定性事实提取 -> 3 角色洁净室盲审 -> 零工具结构化 JSON 汇总 -> 后置 `render_report.py` 严格 Schema 校验与 `audit_report.json`/`audit_report.md` 渲染）与**单流程参数化多厂商切换**（支持 `--provider mock`、单 CLI 与多厂商运行）。

配置与资产遵循三层覆盖优先级（**内置预设 < `~/.simpleflow` 用户全局 < `<repo>/.simpleflow` 项目级**），并支持轻量目录包 `packs/<pack-name>/{flows,lenses,resources}/`（可用 `simpleflow list --pack <name>` 过滤并用 `simpleflow lint --all` 静态检查）。SimpleFlow 图原语由 4 类正交节点构成：`agent`、`synthesize`、`check`、`gate`。

---

## 文档导航

- **使用指南**
  - [快速入门指南（英文）](docs/guides/getting-started.md) — 安装、Provider 配置、首轮审阅、Gate 裁决与多项目工作台
  - [`.sf` 工作流 DSL 参考（英文）](docs/guides/sf-dsl.md) — 节点类型、`->` 与 `~>` 边语义、`access` 权限、会话模式与模板变量
  - [前端 Agent Skill](skills/simpleflow-orchestrator/SKILL.md) — Agent 驱动编排标准作业程序
  - [工作流设计与 Provider 沙箱实践指南（英文）](skills/simpleflow-orchestrator/references/workflow-design.md) — 节点切分边界、三层预设与各 Provider 沙箱/调优实践
- **架构与贡献**
  - [贡献指南](CONTRIBUTING.md) — 开发环境、架构检查与统一验证门控
  - [安全策略](SECURITY.md) — Fail-Closed 权限隔离机制与凭据管理说明
  - [更新日志](CHANGELOG.md) — 版本发布记录
  - [架构设计](docs/DESIGN.md) 与 [ADR 架构决策记录](docs/adr/README.md)

## 开源协议

[MIT](LICENSE)
