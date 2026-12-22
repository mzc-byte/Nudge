import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import readline from 'node:readline';

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();

function startMockHub(expectedToken) {
  const sessions = [
    { id: 'sess-1', name: '前端', cwd: 'C:\\repo', status: 'active', createdAt: 1, lastOutputAt: 1 },
    { id: 'sess-2', name: '后端', cwd: 'C:\\repo', status: 'active', createdAt: 2, lastOutputAt: 2 },
  ];
  const sent = [];

  const server = http.createServer((req, res) => {
    const token = req.headers['x-nudge-token'];
    if (token !== expectedToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    if (req.method === 'GET' && req.url === '/sessions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(sessions));
      return;
    }

    if (req.method === 'POST' && req.url === '/send') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        sent.push(parsed);
        const target = sessions.find((s) => s.name === parsed.to_name);
        if (!target) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Session not found: ${parsed.to_name}` }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            from_name: '前端',
            to_id: target.id,
            to_name: target.name,
            delivered_text: `[来自 前端 的消息]: ${parsed.content}`,
          }),
        );
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, sent });
    });
  });
}

test('bridges/cli-send nudge.mjs supports --list and --to with X-Nudge-Token', async () => {
  const token = 'test-secret-token-123';
  const { server, port, sent } = await startMockHub(token);

  try {
    const env = {
      ...process.env,
      NUDGE_PORT: String(port),
      NUDGE_TOKEN: token,
      NUDGE_SESSION_ID: 'sess-1',
    };
    const cliPath = path.join(ROOT, 'bridges', 'cli-send', 'nudge.mjs');

    const listRes = await execFileAsync(process.execPath, [cliPath, '--list'], { env });
    assert.match(listRes.stdout, /前端/);
    assert.match(listRes.stdout, /后端/);

    const sendRes = await execFileAsync(
      process.execPath,
      [cliPath, '--to', '后端', '接口已就绪'],
      { env },
    );
    assert.match(sendRes.stdout, /已发送至 后端/);
    assert.deepEqual(sent, [
      { from_id: 'sess-1', to_name: '后端', content: '接口已就绪' },
    ]);
  } finally {
    server.close();
  }
});

test('bridges/mcp-server exposes only list_sessions and send_message over stdio JSON-RPC', async () => {
  const token = 'mcp-secret-token-456';
  const { server, port, sent } = await startMockHub(token);

  try {
    const mcpPath = path.join(ROOT, 'bridges', 'mcp-server', 'index.mjs');
    const child = spawn(process.execPath, [mcpPath], {
      env: {
        ...process.env,
        NUDGE_PORT: String(port),
        NUDGE_TOKEN: token,
        NUDGE_SESSION_ID: 'sess-1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout });
    const responses = new Map();
    const waiters = new Map();

    rl.on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id !== undefined) {
        responses.set(msg.id, msg);
        const resolve = waiters.get(msg.id);
        if (resolve) {
          waiters.delete(msg.id);
          resolve(msg);
        }
      }
    });

    const rpc = (id, method, params = {}) =>
      new Promise((resolve) => {
        waiters.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'nudge-mcp-server');

    const toolsRes = await rpc(2, 'tools/list');
    assert.deepEqual(
      toolsRes.result.tools.map((t) => t.name),
      ['list_sessions', 'send_message'],
    );

    const listCall = await rpc(3, 'tools/call', { name: 'list_sessions', arguments: {} });
    assert.match(listCall.result.content[0].text, /前端/);
    assert.match(listCall.result.content[0].text, /后端/);

    const sendCall = await rpc(4, 'tools/call', {
      name: 'send_message',
      arguments: { to: '后端', content: 'MCP 联调测试' },
    });
    assert.match(sendCall.result.content[0].text, /\[来自 前端 的消息\]: MCP 联调测试/);
    assert.equal(sent.length, 1);

    child.stdin.end();
    rl.close();
    child.kill();
  } finally {
    server.close();
  }
});
