# Changelog

## [1.0.1] - 2026-12-14

### 修复与体验优化（6 档全设备 UI 适配全面修复）
- **修复弹窗/选择器布局崩坏**：将侧栏 5 列等宽网格 `.filter-chips-row` 严格收口至 `#sidebarFilters`，彻底修复「设置」弹窗中界面风格/动效/行为选项文字被挤压成 1 字竖排、以及「模型选择器」中推理强度胶囊文字溢出的问题；`.tool-row-card` 支持窄屏优雅折行。
- **重构手机横屏（`844×390`）布局**：将侧栏抽屉断点扩展至 `(max-height: 500px) and (orientation: landscape)`，手机横屏自动收起侧栏释放全宽主对话区，底部工具栏单行无裁切无撞车。
- **重构手机竖屏（`390×844` / `375×667`）顶栏与输入区**：窄屏与横屏顶栏连接状态收拢为 `44×44` 圆点指示器释放标题空间；优化移动端侧栏顶行间距与不透明背景消除 `v1.0.0` 与搜索按钮重叠及文字透底；压缩底部输入区高度并精调三枚策略胶囊宽度，确保模型/沙盒/审批全部完整露出、零右缘裁切。
- **修复右侧 BTW 输入框截断**：精简占位符并对齐 `44px` 最小高度，杜绝移动端双行半截裁切。

## [1.0.0] - 2026-12-14

### Added
- **Codex `app-server` JSON-RPC 2.0 双模通信核心**：完整对接 Codex v2 JSON-RPC 协议；优先经由 `codex app-server proxy` 接入宿主机共享 `codex app-server daemon`，不可用或关闭时自动回退独立托管 `codex app-server --listen stdio://`，支持断线自动重连、事件归一化与优雅退出。
- **Codex 原生开发控制与审批闭环**：支持模型与推理强度（Reasoning Effort）切换、沙盒策略（`read-only / workspace-write / danger-full-access` 红色警示）、审批策略（`on-request / never`）、线程分叉（Fork）/ 压缩（Compact）/ 回滚（Revert）/ 代码审查（Review），以及移动端友好的实时审批与 `requestUserInput` 交互卡片（SSE 自动同步）。
- **结构化实时消息流与右侧四页签检查器**：支持流式 Markdown 语法高亮、可折叠推理摘要与终端命令执行输出、语法着色实时 Diff / 文件补丁视图、实时 Plan 清单、工作区文件树与模糊检索、本地 Skills/MCP/Prompt 模板工作台、账号 Rate Limits 与 Token 消耗面板。
- **独立持久化「旁路提问（BTW）」工作台与 FTS5 全文检索**：支持按主线程持久化存储的多轮只读旁路追问（独立隐藏线程零污染主列表）及单条/批量合并回主会话；内置 `node:sqlite` FTS5 全文搜索、会话内搜索与 Markdown 导出。
- **双 UI 风格、多端自适应 PWA 与零依赖运维 CLI**：提供「精工玻璃版 / 经典原版」双风格、5 套深浅配色、按设备记忆 `85%–130%` 字体缩放、Web Audio 微音效、365 天免重登安全口令与 iOS Bark 推送；配套 `scripts/install.sh`（支持 `--yes` 无人值守）、`scripts/codex-lan`（含 `doctor / daemon / qr / start / restart / reset-pin`）与 `AGENT_DEPLOY.md` 自动化部署规程。
