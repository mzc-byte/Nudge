# Nudge MCP Server

极简本地 stdio MCP Server，仅暴露 `list_sessions()` 与 `send_message(to, content)` 两个工具。
由于 Nudge 会在每个终端子进程中自动注入 `NUDGE_PORT`、`NUDGE_TOKEN`、`NUDGE_SESSION_ID`，因此在 Nudge 终端内启动的 Agent 子进程会自动继承这组环境变量，无需手动填端口或密钥。

## 示例配置（Claude Code / Gemini CLI / Codex）

```json
{
  "mcpServers": {
    "nudge": {
      "command": "node",
      "args": ["<你的项目绝对路径>/bridges/mcp-server/index.mjs"]
    }
  }
}
```
