# Changelog

## [1.7.1] - 2026-12-31

### Fixed & Perf（限额缓存 · 线程列表瘦身 · 侧栏规则对齐 Antigravity · 策略弹窗修复）
- `GET /api/codex/rate-limits` 新增 30 秒 TTL 与单飞并发缓存（支持 `?force=1`），消除重复 RPC 阻塞。
- `GET /api/threads` 对 `preview` 做 240 字截断并将 `groups` 瘦身为轻量摘要，大幅压缩传输体积。
- 侧栏筛选顺序对齐 `全部 / 进行中 / 星标 / 待审批 / 已归档`，补齐折叠项目组活跃圆点与「草稿」标签；统一沙盒+审批弹窗点击后保持展开实时更新。

## [1.7.0] - 2026-12-31

### Unified（AW Unified Shell v1 · 对齐 Antigravity 基准统一壳层）
- 接入共享 `public/css/aw-unified-shell.css`；全局检索嵌回搜索框右侧、返回键移至左上角、极简顶栏（在线隐藏连接胶囊）、沙盒与审批合二为一单策略弹窗、右侧 4 Tab 统一为 `文件 / 工具 / 任务 / BTW`。

## [1.6.1] - 2026-12-31

### Fixed & Added（长线程大 Base64 截断与字节预算 · 防首屏打断 · 三端互跳）
- **根治 Codex 线程加载卡死**：服务端剥离命令输出中的大段图片 Base64 并执行 `1.5MB` 单页字节预算；前端防止后台静默刷新打断首屏线程加载，补齐失败态「重新加载」按钮。
- **三引擎工作台互跳**：新增 `/api/peers/status`、`peerWorkbenches` 配置及侧栏三引擎切换胶囊（Antigravity / Codex / ZCode）。

## [1.6.0] - 2026-12-30

### 性能根治、Codex 0.180.0 原生分页与移动端配对升级
- **彻底解决 `codex app-server` 高 CPU / 内存占用**：后台 FTS5 索引与轮次时间戳改为只读直读 `thread_history_*.sqlite`（SQL 层自动跳过大图 base64 与超大输出）+ 桌面端活跃写入冷却防抖，彻底禁调后台全量 `thread/read(includeTurns: true)`；`thread/list` 默认启用 `useStateDbOnly: true`（旧版自动降级）。
- **Codex 0.180.0 原生分页、共享 Daemon 直连与自愈**：`server/codex-bridge.mjs` 新增零依赖 RFC 6455 Unix Socket WebSocket 客户端直连共享 `codex app-server daemon`（彻底消除历史 proxy 握手超时回退问题）；`GET /api/threads/:id` 支持 `thread/turns/list` 与 `thread/items/list` 原生倒序分页与前端顶部无抖动「加载更早轮次」；新增 LRU 空闲线程 `thread/unsubscribe` 卸载、CLI 版本升级漂移检测与空闲平滑自愈重连、托管子进程 RSS 空闲保护。
- **移动端扫码配对与缩略图桥接**：新增 `GET /api/mobile/pair-qr`（`aw-pair/v1`）与设置页纯本地 SVG 二维码弹窗、`POST /api/auth/login` 支持 `returnToken: true` + `Authorization: Bearer` 鉴权，以及 `/api/fs/raw`、`/api/fs/browse/*`、`/api/uploads/:name` `?thumb=<160..1440>` 缩略图桥接。
- **前后端稳定性修复**：收敛前端 `thread_updated` 列表刷新风暴、修复流式终端输出遮蔽与推理对象渲染、完善审批响应校验与 BTW 并发/隐藏线程隔离、强化 `codex-lan doctor` 诊断；单测扩充至 17/17，离线缓存升级至 `codex-lan-v1.6.0`。

## [1.5.0] - 2026-12-23

### Codex CLI 0.179.0 对齐与体验升级
- 补齐 `model/list` 自动分页缓存、全档推理强度与 `serviceTiers`（Fast/priority）透传、多桶 Rate Limits 实时展示、三段式「进行中」任务看板、侧栏智能活跃防跳排序、按会话未发草稿、全向触控板手势图片灯箱、桌面写锁冲突无损分叉与 128 MB 安全行排空。

## [1.4.0] - 2026-12-15

### 安全加固、性能跃升与新特性
- **安全沙箱与鉴权加固**：修复软链逃逸、macOS APFS 大小写绕过与敏感文件黑名单；工作区文件接口统一收口沙箱；修复 `codex-render.js` XSS；异步 `scrypt` 与可信代理校验；`serveStaticFile` 防崩。
- **引擎、BTW、FTS5 与移动端全修**：修复 `codex-bridge` 重连竞态、`revert`/`compact` 幽灵复活、`BtwManager` 并发与隐藏线程泄漏、FTS5 增量回填与事务、公开版跨 AW Handoff 404（统一 `~/.config/aw-shared/`）、60Hz 流式全屏重绘卡顿、共享 `markdown.js` 单引号高亮错乱及手机横竖屏触控热区/输入框字号/菜单裁切。
- **新特性**：高危命令风险雷达 + 文件审批 Diff 预览 + 上下文水位条、Diff 双列行号与自动换行、`Cmd+K` 万能指令面板、语音速记派单、长按状态灯诊断浮窗、会话一键复盘沉淀、SSE `Last-Event-ID` 续传、`codex-lan doctor --fix`、零依赖 `node:test` 与 GitHub Actions CI。
- **离线缓存升级至 `codex-lan-v1.4.0`**。

## [1.3.2] - 2026-12-14

### 问题修复与体验增强
- **彻底修复 Service Worker 误报假更新提示**：配置版本探测接口后以真实 `version/build` 比对为准，消除页面已是最新版时仍弹出无版本号更新条的循环。
- **支持聊天内本地 Markdown 图片直接渲染与尖括号本地路径链接**：`![说明](/path/to/img.png)` 自动走同源预览并支持灯箱放大，`[标题](</path/to/file>)` 自动渲染为可点击文件芯片。

## [1.3.1] - 2026-12-14

### 问题修复
- **修复工作台反复提示更新且点击后无法消除的问题**：移除 `public/index.html` 中多余的硬编码 `<meta name="app-version">` 并在服务端动态注入唯一版本号与侧栏版本胶囊，避免更新守卫持续比对到旧版。

## [1.3.0] - 2026-12-14

### 新增功能
- **实时内外网检测与智能链接选路**：新增 `GET /api/network/context` 自动区分本机直连、局域网内网、NAS/反代内网中转与外网中转，设置页提供网络状态卡片与本机服务路由策略切换，侧栏底部显示极简网络微标。
- **会话内电脑本地文件/目录与本机 HTTP 预览全能直开**：支持点击 `file://` 链接（含 `#L10-L20` 行号高亮）与反引号本地路径芯片；新增 `GET /api/fs/meta` 与路径式只读托管 `GET /api/fs/browse/...`（保活本地 HTML 相对资源并支持 HTTP `Range 206` 音视频流）；新增严格锁定 `127.0.0.1` 的安全回环反代 `/api/local-proxy/:port/*`，兼容 NAS 子路径反代与外网 HTTPS。
- **离线缓存升级至 `codex-lan-v1.3.0`**。

## [1.2.1] - 2026-12-14

### 更新说明
- **品牌与仓库正式更名为 `Codex AW（AnyWhere）`**：统一 Web 界面、PWA 名称、锁屏/欢迎页、Bark 通知标题与部署文档为 **Codex AW（AnyWhere）**（仓库地址 `cafeteaorme/Codex-AW`），保留原有配置路径确保无缝升级。
- **离线缓存升级至 `codex-lan-v1.2.1`**。

## [1.2.0] - 2026-12-14

### 新增功能
- **4 态侧栏状态、3 档活跃优先排序与子线程折叠收纳**：统一侧栏 4 态语义指示（`待审批` / `待确认` / `运行中` / `空闲`，区分提问与审批）与 3 档排序（默认 `置顶 + 活跃优先`，含独立置顶组、活跃项目上浮与时间分桶）；顶栏状态胶囊支持打开「进行中与待处理线程」总览弹窗，补齐项目快捷 `+` 新建、桌面悬停置顶/星标与侧栏即时 FTS5 正文片段命中预览；派生子线程折叠收纳在父卡 `N 子线程` 下并支持一键返回父线程。
- **实时只读 Git 变更面板与 Diff 审阅（`server/git-inspector.mjs`）**：新增严格只读 `GET /api/workspace/git-status` 与 `GET /api/workspace/git-diff` 接口（零写操作、支持未跟踪文件 Unified 预览），实时展示当前分支、变更文件清单（`M/A/D/R/?` 与 `+N/-M`）及语法着色 Diff，一键触发「让 AI 审查当前变更」或复制 Diff。
- **输入框 `@` 文件与 `$` Skill 自动补全、轻量草稿态与轮次级 Fork / Revert**：`@` 实时模糊检索工作区文件并附带原生 `mention` 项（自动过滤 `.git/` 与 `node_modules/`），`$` 唤起本地 Skills（收藏置顶）；新建会话采用轻量草稿态（首句再建线程），支持按线程草稿缓存、剪贴板贴图与拖拽上传；支持从任意历史轮次分叉（`lastTurnId`）或回滚至该轮前（`beforeTurnId`）。

### 体验优化
- **队列控制、长对话检索、BTW 双合并模式与设置增强**：待发队列支持单条取消与插队；长对话超过 24 轮分段折叠，对话内搜索支持 `<mark>` 词级高亮；BTW 新增角标与「直接发入主线 / 填入输入框」双模式合并；Changelog 升级彩色标签时间轴；设置页新增 4 档字号实时预览、Bark 分事件开关与 `publicBaseUrl` 配置；工具箱支持搜索与星标收藏；Handoff 自动附带工作区精简 Git Diff 与原会话回跳链接；移动端切回前台与 SSE 重连自动静默恢复，更新 Service Worker 缓存至 `codex-lan-v1.2.0`。

## [1.1.0] - 2026-12-14

### 新增与架构升级
- **只读 Codex SQLite 桥接与实时同步（`server/codex-sqlite.mjs`）**：基于 Node 内置 `node:sqlite` 只读接入本地 Codex 状态库（缺失或表结构不同时静默降级），自动为历史会话回填真实 `tokenUsage`、`gitBranch`、`model` 与 `reasoningEffort`（彻底消除历史线程显示 `0 tok` 的问题）；读取 `thread_spawn_edges` 支持多 Agent 父子线程下钻跳转；内置 3 秒轻量轮询监听，即使在独立托管模式下也能实时捕获桌面 App / CLI 的会话更新并推送 `thread_updated` SSE。
- **后台增量 FTS5 全文索引回填**：启动 5 秒后限流补全未索引与 `partial=1` 历史线程正文，使全局搜索覆盖完整历史对话与命令输出。
- **可选对端工作台联动与原子交接箱（Handoff）**：新增 `GET /api/peer/status`（可配 `peerWorkbenchUrl`，未配置或不可达时静默隐藏）、`POST /api/handoff` 与 `GET /api/handoff/:id`（`0600` 权限原子存储 + 24 小时自动清理，支持按 `threadId` 自动抽取近期上下文与 Diff 片段），并支持 Bark 通知携带 `?thread=<id>` 深链直达指定会话。
- **过程步骤折叠组、时间戳与 3 通道独立微音效**：`GET /api/threads/:id` 补齐轮次 `startedAt / completedAt / createdAt` 时间戳供前端渲染消息时间与跨天日期分割线；前端升级过程步骤自动折叠组、修复推理标题 XSS 与原始 Markdown 残留、修复工具页签空态竞态、支持 3 通道独立微音效与非侵入式版本更新守卫。

### 修复与体验优化
- **BTW 合并后自动清理**：`POST /api/threads/:id/btw/merge` 生成合并提示词后自动移除已合并条目（保留未合并与运行中条目）并广播 `btw_updated` SSE，多端即时同步清理状态。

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
