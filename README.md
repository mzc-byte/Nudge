# Nudge

> 极简、轻量的多 Agent 终端分屏与跨会话通信桌面工具 — 基于 **Tauri v2 + Rust PTY + React / xterm.js**。

**English summary:** Nudge is a lightweight desktop workspace for running multiple CLI AI agents side by side. It provides a minimal session sidebar, free-form terminal split panes (xterm.js over real PTY), `/rename` (or `/name` in pi) session naming, and a localhost-only Hub + MCP/CLI bridges so agents in different panes can message each other silently without stealing focus. Windows is the primary tested platform; the architecture is cross-platform.

## 特性

- **极简多终端分屏**：左侧会话列表 + 右侧自由分屏（水平/垂直、拖拽交换/重排、比例调整），每个窗格是真实的本机 Shell（Windows 优先 `pwsh`，回退 `powershell.exe`；macOS / Linux 使用 `$SHELL`）。
- **轻量**：使用系统 WebView2（Tauri v2）与 Rust `portable-pty`，避免 Electron 多开卡顿。
- **终端渲染**：`@xterm/xterm` + `@xterm/addon-fit`，完整支持 ANSI、方向键、Ctrl+C、Tab 补全与中文输入输出（UTF-8 跨块解码安全）。
- **无感命名**：在任一终端输入 `/rename <新名称>`（Claude Code / Codex）或 `/name <新名称>`（pi）自动同步侧边栏与标题栏；也支持侧边栏/标签页双击改名。
- **文件夹选择**：`+ 新建会话` 使用默认目录；右侧文件夹按钮可选择任意已有目录作为工作目录。
- **跨终端静默传话（不抢焦点）**：
  - 本地 Hub：仅监听 `127.0.0.1:<随机端口>`，所有请求需带 `X-Nudge-Token`（每个启动周期随机生成，仅通过子进程环境变量下发）。
  - 注入前等待目标终端输出静止约 1.5 秒（最长等待 20 秒），写入消息后延迟 100ms 发送回车唤醒目标 Agent；多行消息自动压成单行。
  - 每个终端子进程自动注入 `NUDGE_PORT`、`NUDGE_TOKEN`、`NUDGE_SESSION_ID`，并把内置 `nudge` CLI 目录前置到 `PATH`。
- **Agent 无关双通道**：
  - **MCP Server**（原生内嵌）：同一个 `Nudge.exe` 以 `--nudge-mcp` 参数运行 stdio JSON-RPC MCP Server，仅暴露 `list_sessions()` 与 `send_message(to, content)`；Nudge 启动时会自动检测本机已安装的 Claude Code / pi / Antigravity CLI / Codex，并把 Nudge MCP Server 写入它们的用户级配置，用户无需手动配置，也无需安装 Node.js。
  - **CLI**（原生内嵌 `--nudge-cli`）：Nudge 启动时生成 `nudge.cmd` / `nudge` 包装器并前置到 `PATH`，在 Nudge 终端中直接运行 `nudge --list` 或 `nudge --to "<目标会话名>" "<消息内容>"`；适合不支持 MCP 的 Agent 或手动测试。
- **Windows 剪贴板习惯**：`Ctrl+Shift+C` 复制、`Ctrl+Shift+V` 粘贴；`Ctrl+C` 有选区时复制并清空选区、无选区时透传 `SIGINT`；右键有选区复制 / 无选区粘贴。
- **退出清理**：关闭应用或会话时终止并释放 PTY 子进程，避免残留 `powershell.exe` / `conhost.exe`。

## 明确不做

不做 Electron、内置浏览器、代码编辑器、Diff 视图、独立消息历史面板；消息转发纯透明直通，不设轮数上限、不做客套检测或自动熔断；不自动管理 Git Worktree；不绑定任何单一 Agent 厂商。上下文直接在各分屏终端里滚轮回看。

## 技术栈

| 层 | 技术 |
| :--- | :--- |
| 桌面容器 | Tauri v2（Windows WebView2 / macOS WKWebView / Linux WebKitGTK） |
| 前端 | React 19 + TypeScript + Vite + Tailwind CSS + `react-resizable-panels` |
| 终端 | `@xterm/xterm` + `@xterm/addon-fit` |
| 后端 | Rust + `portable-pty` + `tokio` + `axum` + `dashmap` + `serde` |
| 桥接 | Rust 原生内嵌（`--nudge-mcp` / `--nudge-cli`，无需 Node.js）；`bridges/` 另保留 Node 版兼容实现 |

## 开发与构建

### 前置环境

- **Windows**：Node.js 20+（仅开发/构建需要）、Rust（`rustup` + `stable-x86_64-pc-windows-msvc`）、Microsoft C++ Build Tools（含「使用 C++ 的桌面开发」/ Windows SDK）、WebView2 Runtime（Win10 1803+ / Win11 通常自带）。
- **macOS / Linux**：Node.js 20+、Rust stable、对应系统 WebView 依赖（架构原生支持，欢迎测试反馈与 PR）。

### 安装依赖

```powershell
npm install --legacy-peer-deps
```

> 项目 `package.json` 中 `esbuild` 等 peer 版本范围存在上游小冲突，使用 `--legacy-peer-deps` 安装即可（不会修改 `package.json`）。

### 开发运行

```powershell
npm run tauri dev
```

### 前端构建 / 检查 / 测试

```powershell
npm run build
npm run lint
npm test          # 前端单测 + bridges 测试
cd src-tauri; cargo test
```

### 打包

```powershell
npm run tauri build
```

产物位于 `src-tauri/target/release/bundle/`（Windows：`.msi` / NSIS `.exe`）。Linux/macOS 可在对应系统上构建 `.deb`/`.AppImage`/`.dmg`。

## 使用

1. 启动 Nudge，自动创建一个默认会话并显示真实 PowerShell 提示符。
2. 点击左侧 **+ 新建会话** 使用默认目录新建；点击旁边文件夹按钮选择目录新建。点击任意窗格标题栏的 **+** 可快速新建 PowerShell 窗格（向右分屏）；拖动窗格标题栏或左侧会话到其他窗格的左/右/上/下边缘，可自由调整左右或上下排列。
3. 在任意终端输入 `/rename 前端`（pi 中为 `/name 前端`），会话名立即同步。
4. 终端内运行 `nudge --list` 查看在线会话，`nudge --to "前端" "接口已更新，请联调"` 向目标终端静默发送消息并回车唤醒。

### MCP 配置（Claude Code / pi / Antigravity CLI / Codex 等）

**默认无需手动配置**：每次启动 Nudge 时会自动检测本机已存在的 Agent（`~/.claude.json` 或 `~/.claude`、`~/.pi/agent`、`~/.gemini`、`~/.codex`），并把指向上一次启动的 Nudge 可执行文件的 `--nudge-mcp` 原生 MCP Server 条目写入/更新到它们的用户级配置，同时保留其它已有设置。新装 Agent 后重启 Nudge 即可重新检测。在 Nudge 终端里新启动的 Agent 会自动继承 `NUDGE_PORT` / `NUDGE_TOKEN` / `NUDGE_SESSION_ID`，直接就能调用 `list_sessions` / `send_message`。

如果需要在未检测到的环境里手动配置，可在支持 MCP 的 Agent 配置中加入（路径替换为实际 Nudge 可执行文件路径）：

```json
{
  "mcpServers": {
    "nudge": {
      "command": "<你的 Nudge 安装目录>/Nudge.exe",
      "args": ["--nudge-mcp"]
    }
  }
}
```

仓库内的 `bridges/mcp-server/index.mjs` 与 `bridges/cli-send/` 是等价的 Node.js 兼容实现，仅用于测试或特殊环境，正常运行不再需要 Node.js。

也可在 Nudge 终端内直接调用原生 `nudge` CLI（Nudge 启动时会生成包装器并自动加入 `PATH`）。

## 架构概览

```
src/                     React + TypeScript 前端
  components/            Sidebar / SplitLayoutRenderer / TerminalPane（xterm.js）
  services/              bridge 运行时选择、ptyBridge（Mock）、ptyBridge.tauri（真实后端）
  utils/                 layoutTree 分屏树
src-tauri/               Rust 后端
  src/pty_manager.rs     PTY 会话池、环境变量注入、/rename 与 /name 拦截、防刷屏注入、UTF-8 分块解码
  src/hub_server.rs      127.0.0.1 本地 HTTP Hub（/sessions、/send、X-Nudge-Token）
  src/bridge.rs          原生内嵌 MCP Server（--nudge-mcp）与 nudge CLI（--nudge-cli）
  src/agent_setup.rs     启动时自动为已安装 Agent 写入 Nudge MCP 配置
  src/main.rs            Tauri 命令注册、启动 Hub、退出清理
bridges/                 Node 版兼容适配层（测试/特殊环境用）
  mcp-server/            极简 stdio MCP Server
  cli-send/              轻量 nudge CLI
```

## 已知说明

- 界面的网页预览（`npm run dev` 在浏览器打开）使用 Mock 终端数据，仅用于 UI 开发预览；真实 Shell 功能需通过 `npm run tauri dev` 或打包版运行。
- 内置 MCP/CLI 已改为 Rust 原生内嵌，终端用户无需安装 Node.js；仓库内 `npm test` 的 bridges 测试与官方 JS 兼容脚本仍使用 Node.js。
- 图标为初始版本，可按需替换 `src-tauri/icons/`（或运行 `npm run tauri icon <1024px.png>` 重新生成）。

## License

[MIT](LICENSE)
