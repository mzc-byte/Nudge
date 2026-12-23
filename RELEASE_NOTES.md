### 本次更新

- **跨 Agent 通信开箱即用**：内置原生 MCP Server 和 `nudge` 命令，启动时自动为 Claude Code、pi、Antigravity CLI、Codex 配置好，不再需要安装 Node.js。
- **会话管理更顺手**：支持拖拽调整窗格布局和拖拽会话标签；`/rename`（pi 为 `/name`）会同步更新标签页和侧边栏名称；关闭窗格会同时关闭对应会话，且同一会话不会重复打开。
- **状态与图标**：侧边栏和标签页显示 Claude Code、Codex、pi、Antigravity 的官方图标，以及任务运行中的转圈状态。
- **终端体验修复**：修复输入时界面左移、pi 等全屏 TUI 无法用鼠标滚轮回看历史的问题；终端主题、字体和行距对齐 Orca，隐藏滚动条但保留滚轮滚动。
- **安装与离线使用**：修复安装包图标为 Nudge logo，移除 Google Fonts 外部依赖；运行只需要 Windows 自带的 PowerShell 和 WebView2。
