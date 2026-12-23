#!/usr/bin/env node
/**
 * Nudge Minimal Local stdio MCP Server
 * -----------------------------------------------------------------------------
 * 零外部依赖（基于 Node.js 18+ 原生 fetch 与标准输入输出 JSON-RPC 2.0），
 * 供 Claude Code / Gemini CLI / Codex 等支持 MCP 的 Agent 自动调用。
 *
 * 读取环境变量：
 *   - NUDGE_PORT       本地 Hub 监听端口（仅连接 127.0.0.1）
 *   - NUDGE_TOKEN      本次启动生成的随机鉴权 Token（通过 X-Nudge-Token 请求头传递）
 *   - NUDGE_SESSION_ID 当前终端所属会话 ID
 *
 * 仅暴露两个工具：
 *   1. list_sessions()
 *   2. send_message(to, content)
 */

import readline from 'node:readline';

const SERVER_INFO = {
  name: 'nudge-mcp-server',
  version: '0.1.0',
};

const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'list_sessions',
    description:
      '列出当前 Nudge 工作台中所有在线终端会话（包含会话名称、ID 与状态）。Nudge 会话包含所有类型的 CLI Agent（Claude Code / pi / Codex / Antigravity 等）；需要与其他 Agent 会话通信时，请优先用本工具查看会话列表，而不是只识别 Claude 会话的内置工具。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description:
      '向指定名称的 Nudge 在线终端会话发送消息（支持 Claude Code / pi / Codex / Antigravity 等任意 Agent 会话），消息将透明注入目标终端流并触发唤醒。',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: '目标在线会话名称（可通过 list_sessions 获取）。',
        },
        content: {
          type: 'string',
          description: '要发送给目标会话的消息正文。',
        },
      },
      required: ['to', 'content'],
      additionalProperties: false,
    },
  },
];

function getHubConfig() {
  const rawPort = process.env.NUDGE_PORT?.trim() ?? '';
  const token = process.env.NUDGE_TOKEN?.trim() ?? '';
  const sessionId = process.env.NUDGE_SESSION_ID?.trim() ?? '';

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('缺少有效的 NUDGE_PORT 环境变量（请在 Nudge 终端会话内启动）。');
  }
  if (!token) {
    throw new Error('缺少 NUDGE_TOKEN 环境变量（请在 Nudge 终端会话内启动）。');
  }

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    sessionId,
  };
}

async function callHub(path, options = {}) {
  const { baseUrl, token } = getHubConfig();
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      'X-Nudge-Token': token,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const message = parsed?.error || `Hub 请求失败 (HTTP ${res.status})`;
    throw new Error(message);
  }
  return parsed;
}

async function executeTool(name, args) {
  if (name === 'list_sessions') {
    const sessions = await callHub('/sessions', { method: 'GET' });
    const currentId = process.env.NUDGE_SESSION_ID?.trim() ?? '';
    const formatted =
      Array.isArray(sessions) && sessions.length > 0
        ? sessions
            .map((s) => `${s.id === currentId ? '*' : ' '} ${s.name} (${s.id}) [${s.status}]`)
            .join('\n')
        : '当前没有在线会话。';

    return {
      content: [
        {
          type: 'text',
          text: formatted,
        },
      ],
    };
  }

  if (name === 'send_message') {
    const to = typeof args?.to === 'string' ? args.to.trim() : '';
    const content = typeof args?.content === 'string' ? args.content.trim() : '';
    if (!to || !content) {
      return {
        isError: true,
        content: [{ type: 'text', text: '参数错误：to 和 content 均不能为空。' }],
      };
    }

    const { sessionId } = getHubConfig();
    const result = await callHub('/send', {
      method: 'POST',
      body: {
        from_id: sessionId,
        to_name: to,
        content,
      },
    });

    return {
      content: [
        {
          type: 'text',
          text: `已投递至 ${result.to_name}: ${result.delivered_text}`,
        },
      ],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handleRequest(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return;
  }

  // Notifications have no `id` and must not emit a response
  const isNotification = msg.id === undefined || msg.id === null;

  try {
    switch (msg.method) {
      case 'initialize': {
        if (!isNotification) {
          sendJsonRpc({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: {
                tools: {},
              },
              serverInfo: SERVER_INFO,
            },
          });
        }
        return;
      }

      case 'notifications/initialized': {
        return;
      }

      case 'ping': {
        if (!isNotification) {
          sendJsonRpc({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
        return;
      }

      case 'tools/list': {
        if (!isNotification) {
          sendJsonRpc({
            jsonrpc: '2.0',
            id: msg.id,
            result: { tools: TOOLS },
          });
        }
        return;
      }

      case 'tools/call': {
        const toolName = msg.params?.name;
        const toolArgs = msg.params?.arguments ?? {};
        try {
          const result = await executeTool(toolName, toolArgs);
          if (!isNotification) {
            sendJsonRpc({ jsonrpc: '2.0', id: msg.id, result });
          }
        } catch (err) {
          if (!isNotification) {
            sendJsonRpc({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: err instanceof Error ? err.message : String(err),
                  },
                ],
              },
            });
          }
        }
        return;
      }

      default: {
        if (!isNotification) {
          sendJsonRpc({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32601,
              message: `Method not found: ${msg.method}`,
            },
          });
        }
      }
    }
  } catch (err) {
    if (!isNotification) {
      sendJsonRpc({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal error',
        },
      });
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    void handleRequest(parsed);
  } catch (err) {
    process.stderr.write(
      `[nudge-mcp-server] Invalid JSON-RPC line: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
});
