#!/usr/bin/env node
/**
 * Nudge Fallback CLI (`nudge`)
 * -----------------------------------------------------------------------------
 * 供不支持 MCP 的 Agent 或人工在终端中直接调用：
 *   - nudge --list
 *   - nudge --to "<目标名>" "<内容>"
 *
 * 读取 Nudge 注入的环境变量：NUDGE_PORT、NUDGE_TOKEN、NUDGE_SESSION_ID
 */

function printUsage() {
  console.log(
    [
      '用法:',
      '  nudge --list                      列出所有在线会话',
      '  nudge --to "<目标名>" "<内容>"    向目标会话终端流注入消息',
    ].join('\n'),
  );
}

function getHubConfig() {
  const rawPort = process.env.NUDGE_PORT?.trim() ?? '';
  const token = process.env.NUDGE_TOKEN?.trim() ?? '';
  const sessionId = process.env.NUDGE_SESSION_ID?.trim() ?? '';

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('未检测到有效的 NUDGE_PORT 环境变量，请在 Nudge 终端窗口中运行本命令。');
  }
  if (!token) {
    throw new Error('未检测到 NUDGE_TOKEN 环境变量，请在 Nudge 终端窗口中运行本命令。');
  }

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    sessionId,
  };
}

async function run() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printUsage();
    process.exit(0);
  }

  if (args[0] === '--list' || args[0] === '-l') {
    const { baseUrl, token, sessionId } = getHubConfig();
    const res = await fetch(`${baseUrl}/sessions`, {
      method: 'GET',
      headers: { 'X-Nudge-Token': token },
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error || `获取会话列表失败 (HTTP ${res.status})`);
    }

    if (!Array.isArray(data) || data.length === 0) {
      console.log('在线会话 (0)');
      return;
    }

    console.log(`在线会话 (${data.length}):`);
    for (const s of data) {
      const marker = s.id === sessionId ? '*' : ' ';
      console.log(`  ${marker} ${String(s.name).padEnd(18, ' ')}  ${s.id}  ${s.status}`);
    }
    return;
  }

  if (args[0] === '--to') {
    const targetName = args[1]?.trim() ?? '';
    const content = args.slice(2).join(' ').trim();

    if (!targetName || !content) {
      console.error('参数不足。用法: nudge --to "<目标名>" "<内容>"');
      process.exit(1);
    }

    const { baseUrl, token, sessionId } = getHubConfig();
    const res = await fetch(`${baseUrl}/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nudge-Token': token,
      },
      body: JSON.stringify({
        from_id: sessionId,
        to_name: targetName,
        content,
      }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error || `发送消息失败 (HTTP ${res.status})`);
    }

    console.log(`已发送至 ${data.to_name}: ${content}`);
    return;
  }

  console.error(`未知参数: ${args[0]}`);
  printUsage();
  process.exit(1);
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
