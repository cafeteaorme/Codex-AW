# Codex AW（AnyWhere）

**Codex AW（AnyWhere）** 是面向 **iPhone / iPad / 局域网与 Tailscale 浏览器** 的随时随地直连 **OpenAI Codex** 工作台。  
**零外部 npm 依赖**，纯 Node.js（`>= 22.5`）驱动，不经过第三方云端中转、手机端免代理，直连你本机运行的 `codex app-server` 环境（支持 **macOS** 与 **Linux**）。

---

## 最快上手：交给你的 AI Agent 自动部署

如果你正在使用 **Codex、Claude Code、Gemini CLI、Cursor** 等任意支持终端命令的 AI Agent，直接复制下面这段话发给它即可自动完成环境体检、安装配置、常驻守护与健康验收：

```text
请拉取仓库 https://github.com/cafeteaorme/Codex-AW 并严格按照仓库根目录的 AGENT_DEPLOY.md 执行部署：
1. 先检查本机 Node.js (>=22.5.0) 与 codex CLI (`codex --version` 及 `codex app-server`) 环境；
2. 克隆到 ~/Codex-AW（或你推荐的工作目录），以非交互模式运行 ./scripts/install.sh --yes 完成初始化与开机常驻（默认端口 8788）；
3. 运行 codex-lan doctor 并校验 http://127.0.0.1:8788/api/health 返回 ok:true；
4. 最后把本机地址、局域网 Wi-Fi 地址、Tailscale 地址（如有）、初始访问口令（若是首次自动生成）以及 iPhone 添加 PWA 的步骤整理给我。
```

> Agent 完整可执行规程详见 [AGENT_DEPLOY.md](./AGENT_DEPLOY.md)。

---

## 核心特性（v1.4.0）

### 1. 原生 `codex app-server` 双模直连引擎
- **共享 Daemon 优先 + 自动回退**：优先经由 `codex app-server proxy` 接入宿主机共享 `codex app-server daemon`（多端实时共享线程状态），若未启动或手动关闭则自动回退到独立托管 `codex app-server --listen stdio://`，并支持一键重连与连接态实时显示。
- **Codex 原生会话操控**：随时切换模型与推理强度（Reasoning Effort）、沙盒模式（`read-only / workspace-write / danger-full-access` 红色警示）、审批策略（`on-request / never`），并支持线程分叉（Fork）、上下文压缩（Compact）、回滚（Revert）与代码审查（Review）。
- **移动端友好的实时审批与交互提问卡片**：当 Codex 请求命令执行、文件修改、权限提升或向用户提问（`requestUserInput`）时，手机端即时弹出清晰操作卡片（允许 / 拒绝 / 本会话放行 / 多选提交），并在任意终端处理后通过 SSE 自动同步解除。

### 2. 结构化实时流、检查器与独立「旁路提问」工作台
- **结构化流式阅读**：流式 Markdown 语法高亮、可折叠推理摘要、可折叠命令终端输出流、语法着色实时 Diff / 文件补丁预览、实时 Plan 清单，以及账号 Rate Limits 与 Token 消耗面板。
- **独立持久化「旁路提问（BTW）」工作台**：右侧专属页签支持围绕当前主线程开展多轮只读并行追问（底层使用隐藏注册的独立 Codex 线程，零污染主线程列表），支持单条或批量**「合并到主会话」**。
- **运行中「停止 + 发送」双按钮 + 全文搜索**：输出期间可随时中断、立即插话或排入待发队列；内置 `node:sqlite` FTS5 全文检索、会话内搜索（`Cmd/Ctrl+Shift+F`）与一键导出 Markdown。
- **快捷工作台（Skills / MCP / Prompt 模板）与跨 AW 无缝接力**：自动扫描本机 `~/.codex/skills` 与 `~/.agents/skills`，内置可自定义保存的常用 Prompt 模板库；并通过中性共享目录 `~/.config/aw-shared/` 与 Antigravity AW 自动双向同步工作区书签、Bark 推送配置及 24 小时 TTL 原子会话交接包（Cross-AW Handoff）。

### 3. 精致阅读、多端自适应与 PWA 体验
- **双 UI 风格 × 5 套深浅配色 × 字体缩放**：提供「精工玻璃版 / 经典原版」双风格、5 套深浅配色、按设备独立记忆的 `85%–130%` 字体缩放与纯 Web Audio 程序化微音效。
- **iPhone / iPad 原生级 PWA**：全站 0 UI Emoji（统一矢量 SVG），内置本地自托管 `Inter` + `JetBrains Mono` 字体，针对手机竖屏/横屏、iPad 与桌面 6 档视口真实构图适配；支持相册/拍照上传附件、365 天免重登安全会话与可选 **iOS Bark** 完成/审批推送。

---

## 环境要求（前置准备）

| 依赖项 | 要求 | 获取方式与官方地址 |
| :--- | :--- | :--- |
| **操作系统** | macOS 13+ 或 Linux (x86_64 / arm64) | macOS 原生支持 `launchd` 开机常驻；Linux 支持 `systemd --user` |
| **Node.js** | **>= 22.5.0**（必须，内置 `node:sqlite`） | 官方下载：[nodejs.org](https://nodejs.org/)；macOS 可用 [Homebrew](https://brew.sh/)：`brew install node` |
| **Codex CLI (`codex`)** | 必须已安装并完成登录（支持 `codex app-server`） | 官方文档：[developers.openai.com/codex](https://developers.openai.com/codex) |
| **Git** | 任意现代版本 | macOS：`xcode-select --install`；Ubuntu/Debian：`sudo apt install git` |
| **Tailscale** | 可选（强烈推荐外出访问） | 官网下载：[tailscale.com/download](https://tailscale.com/download)（宿主机与手机登录同一账号即可公网加密直连） |
| **iOS Bark** | 可选（任务完成与审批推送） | App Store：[Bark](https://apps.apple.com/app/bark-customed-notifications/id1403753865) |

> **零 `npm install`**：本项目服务端与前端均不依赖任何第三方 npm 包，克隆后可直接运行。

---

## 手动部署步骤

### 方式一：macOS 一键安装（推荐，30 秒搞定）

1. **确认 Node.js >= 22.5 且 `codex` 已安装登录**：
   ```bash
   node -v
   codex --version
   ```
2. **克隆仓库并运行安装向导**：
   ```bash
   git clone https://github.com/cafeteaorme/Codex-AW.git ~/Codex-AW
   cd ~/Codex-AW
   ./scripts/install.sh
   ```
3. 安装脚本会自动完成：
   - 校验 Node.js `>= 22.5.0`（含 `node:sqlite`）与 `codex` CLI；
   - 创建 `~/bin/codex-lan` 全局管理命令；
   - 设置访问口令（直接回车将自动生成 6 位随机口令，以 `scrypt` 加盐哈希保存在 `~/.config/codex-lan/config.json`）；
   - 注册并启动 macOS `launchd` 开机常驻服务（默认端口 `8788`），校验 `/api/health`，并打印局域网与 Tailscale 访问地址及终端二维码。
4. **（如终端提示找不到 `codex-lan`）将 `~/bin` 加入 PATH**：
   ```bash
   echo 'export PATH="$HOME/bin:$PATH"' >> ~/.zshrc
   source ~/.zshrc
   ```
5. **一键体检验收**：
   ```bash
   codex-lan doctor
   ```

### 方式二：Linux 部署（含 `systemd --user` 开机常驻）

1. **安装 Node.js >= 22.5**（推荐 [nvm](https://github.com/nvm-sh/nvm) 或 [NodeSource](https://github.com/nodesource/distributions)）与 Codex CLI。
2. **克隆并执行安装脚本**：
   ```bash
   git clone https://github.com/cafeteaorme/Codex-AW.git ~/Codex-AW
   cd ~/Codex-AW
   ./scripts/install.sh
   ```
   - 若系统启用了 `systemd --user`，脚本会自动生成 `~/.config/systemd/user/codex-lan.service` 并启动。
   - 如希望退出 SSH 会话后服务继续保持后台运行，执行一次：
     ```bash
     loginctl enable-linger "$USER"
     ```
   - 若在容器或无 `systemd` 环境下运行，可直接前台或后台启动：
     ```bash
     CODEX_LAN_INIT_PIN="123456" CODEX_LAN_PORT=8788 node server/index.mjs
     ```

### 方式三：无人值守 / 脚本化一键部署

适用于脚本自动化或 AI Agent 直接执行（不会卡在交互式口令提示）：

```bash
git clone https://github.com/cafeteaorme/Codex-AW.git ~/Codex-AW
cd ~/Codex-AW
CODEX_LAN_INIT_PIN="请替换为你的口令" ./scripts/install.sh --yes
~/bin/codex-lan doctor
```

> 不传 `CODEX_LAN_INIT_PIN` 时，`--yes` 模式会自动生成一个 6 位随机口令并输出到终端一次。

---

## iPhone / iPad 添加为独立 PWA App

1. 确保手机与宿主机处于**同一局域网 Wi-Fi**，或双端已登录同一 **Tailscale** 账号。
2. 在宿主机运行 `codex-lan qr` 查看访问地址（例如 `http://192.168.x.x:8788/` 或 `http://100.x.y.z:8788/`）。
3. 在手机 **Safari** 中打开该地址，输入访问口令解锁（单设备登录默认保持 **365 天**，HTTPS 反代自动启用 `Secure`）。
4. 点击 Safari 底部 **分享按钮 → 添加到主屏幕**，即可获得无地址栏的全屏原生感 PWA 工作台。
5. （可选）点击侧边栏左下角 **设置**，填入 **iOS Bark 推送链接**并点「测试 Bark」，长任务完成或需要审批时手机即刻收到通知。

---

## 常用运维命令（`codex-lan`）

```bash
codex-lan doctor            # 全链路自检（Node/sqlite、codex、daemon、配置权限、守护 PATH、Tailscale 与 /api/health）
codex-lan doctor --fix      # 自动修复配置权限(0600)、刷新守护 PATH 并安全重启服务
codex-lan status            # 查看服务健康状态与局域网 / Tailscale 地址
codex-lan daemon status     # 查看共享 codex app-server daemon 状态
codex-lan daemon start      # 启动共享 codex app-server daemon
codex-lan daemon stop       # 停止共享 codex app-server daemon
codex-lan qr                # 打印访问地址（已装 qrencode 或 python qrcode 时输出终端二维码）
codex-lan start             # 启动常驻守护进程（macOS launchd / Linux systemd --user）
codex-lan restart           # 完整卸载重装并热重启服务（更新代码、端口或 Node 路径后使用）
codex-lan stop              # 停止后台服务
codex-lan logs              # 实时查看 stdout / stderr 日志
codex-lan reset-pin         # 重新设置登录访问口令（支持 CODEX_LAN_NEW_PIN 非交互修改）
codex-lan uninstall-daemon  # 卸载开机自启守护进程
node --test tests/core.test.mjs  # 运行零外部依赖核心单测套件
```

---

## 环境变量与本地数据隔离

| 项目 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `CODEX_LAN_PORT` | `8788` | HTTP / SSE 监听端口 |
| `CODEX_LAN_HOST` | `0.0.0.0` | 监听地址（`0.0.0.0` 同时监听局域网与 Tailscale） |
| `CODEX_LAN_INIT_PIN` | 随机 6 位 | 首次初始化 `config.json` 时的初始访问口令 |
| `CODEX_LAN_CONFIG_DIR` | `~/.config/codex-lan` | 自定义配置与数据目录（支持多开实例） |
| `AW_SHARED_CONFIG_DIR` | `~/.config/aw-shared` | 跨 AW（Codex / Antigravity）中性共享目录（同步书签、Bark 配置与 `handoffs/` 原子交接包） |
| `CODEX_BIN` | 自动探测 | 手动指定 `codex` 可执行文件路径 |
| `~/.config/codex-lan/config.json` | `0600` | 本地持久化配置（端口、口令 scrypt 哈希、工作区书签、线程标注、Bark 配置） |
| `~/.config/codex-lan/search.db` | `0600` | 本地 SQLite FTS5 线程全文索引 |
| `~/.config/codex-lan/btw-threads/` | `0700` | 按主线程 ID 持久化的旁路提问多轮记录 |
| `~/.config/aw-shared/handoffs/` | `0700` | 跨 AW 原子交接包目录（24 小时自动 TTL 过期清理） |

---

## 安全说明

- **严禁裸露公网**：本工作台具备宿主机代码读写与命令执行能力，请仅在家庭/公司私有局域网或 **Tailscale / WireGuard** 等私有加密组网内访问；若经由 Nginx / Caddy 暴露 HTTPS，请务必叠加额外访问控制。
- **凭据与代码严格隔离**：所有口令哈希、会话令牌、Bark 链接与旁路记录均存于 `~/.config/codex-lan/`（`0600` 权限），不会写入代码目录。
- **设备丢失应急**：在宿主机执行 `codex-lan reset-pin` 修改口令并刷新登录态。

---

## 常见问题（FAQ）

1. **提示 `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`？**
   - Node.js 版本低于 `22.5.0`。请升级至 Node 22 LTS（`>= 22.5`）或 Node 24 后重试。
2. **显示「独立托管」而非「Daemon 共享实时」？**
   - 说明宿主机尚未启动 `codex app-server daemon`。执行 `codex-lan daemon start` 后点击界面右上角重连或 `codex-lan restart` 即可切至共享模式；即使不启动 daemon，独立托管模式依然完整可用。
3. **手机打不开局域网地址？**
   - 检查 macOS「系统设置 → 网络 → 防火墙」或 Linux `ufw` 是否放行了 `8788` 端口 / `node` 入站连接；部分路由器开启了「AP 隔离」会阻断局域网设备互访。外出或跨网段强烈建议双端安装 [Tailscale](https://tailscale.com/download)。
4. **如何升级到最新版本？**
   ```bash
   cd ~/Codex-AW
   git pull --ff-only
   codex-lan restart
   ```
   浏览器端会自动弹出底部轻量更新提示胶囊，点击即可平滑刷新至新版（未发草稿或运行中任务会自动保护）。

---

## 开源协议、第三方致谢与免责声明

- **开源协议**：本项目采用 [MIT License](./LICENSE) 开源。
- **第三方资源致谢**：内置自托管 **Inter** 与 **JetBrains Mono** 字体（SIL Open Font License 1.1）及 **Lucide Icons** 风格 SVG 图标路径（ISC License），完整版权原文见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
- **免责声明**：本项目是基于公开 `codex` CLI 与 `codex app-server` JSON-RPC 协议构建的非官方内网工作台工具，与 OpenAI 无隶属或背书关系。
