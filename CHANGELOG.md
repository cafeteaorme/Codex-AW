# Changelog

## [1.0.0] - 2026-12-14

### Added
- **Codex `app-server` JSON-RPC 2.0 双模通信核心**：完整对接 Codex v2 JSON-RPC 协议；优先经由 `codex app-server proxy` 接入宿主机共享 `codex app-server daemon`，不可用或关闭时自动回退独立托管 `codex app-server --listen stdio://`，支持断线自动重连、事件归一化与优雅退出。
- **Codex 原生开发控制与审批闭环**：支持模型与推理强度（Reasoning Effort）切换、沙盒策略（`read-only / workspace-write / danger-full-access` 红色警示）、审批策略（`on-request / never`）、线程分叉（Fork）/ 压缩（Compact）/ 回滚（Revert）/ 代码审查（Review），以及移动端友好的实时审批与 `requestUserInput` 交互卡片（SSE 自动同步）。
- **结构化实时消息流与右侧四页签检查器**：支持流式 Markdown 语法高亮、可折叠推理摘要与终端命令执行输出、语法着色实时 Diff / 文件补丁视图、实时 Plan 清单、工作区文件树与模糊检索、本地 Skills/MCP/Prompt 模板工作台、账号 Rate Limits 与 Token 消耗面板。
- **独立持久化「旁路提问（BTW）」工作台与 FTS5 全文检索**：支持按主线程持久化存储的多轮只读旁路追问（独立隐藏线程零污染主列表）及单条/批量合并回主会话；内置 `node:sqlite` FTS5 全文搜索、会话内搜索与 Markdown 导出。
- **双 UI 风格、多端自适应 PWA 与零依赖运维 CLI**：提供「精工玻璃版 / 经典原版」双风格、5 套深浅配色、按设备记忆 `85%–130%` 字体缩放、Web Audio 微音效、365 天免重登安全口令与 iOS Bark 推送；配套 `scripts/install.sh`（支持 `--yes` 无人值守）、`scripts/codex-lan`（含 `doctor / daemon / qr / start / restart / reset-pin`）与 `AGENT_DEPLOY.md` 自动化部署规程。
