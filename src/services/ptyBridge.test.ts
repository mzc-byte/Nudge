import test from 'node:test';
import assert from 'node:assert/strict';
import { MockPtyBridge, parseTerminalCommand } from './ptyBridge';
import type { PtyOutputChunk } from '../types/terminal';

test('parseTerminalCommand parses /rename, nudge --list, and nudge --to accurately', () => {
  assert.deepEqual(parseTerminalCommand('/rename 前端'), {
    type: 'rename',
    newName: '前端',
  });

  assert.deepEqual(parseTerminalCommand('nudge --list'), {
    type: 'nudge-list',
  });

  assert.deepEqual(parseTerminalCommand('nudge --to Session-2 接口已就绪，请开始联调'), {
    type: 'nudge-to',
    targetName: 'Session-2',
    message: '接口已就绪，请开始联调',
  });

  assert.deepEqual(parseTerminalCommand('nudge --to "My Backend" ping 123'), {
    type: 'nudge-to',
    targetName: 'My Backend',
    message: 'ping 123',
  });
});

test('MockPtyBridge intercepts /rename and updates session list immediately', async () => {
  const bridge = new MockPtyBridge(['Session-1', 'Session-2']);
  const [s1] = bridge.listSessions();

  let notifiedNames: string[] = [];
  const unsub = bridge.onSessionsChange((sessions) => {
    notifiedNames = sessions.map((s) => s.name);
  });

  await bridge.writeInput(s1.id, '/rename 前端\n');
  unsub();

  assert.deepEqual(notifiedNames, ['前端', 'Session-2']);
  assert.equal(bridge.listSessions()[0].name, '前端');
});

test('MockPtyBridge handles nudge --list and injects nudge --to into target stream', async () => {
  const bridge = new MockPtyBridge(['Session-1', 'Session-2']);
  const [s1, s2] = bridge.listSessions();

  await bridge.renameSession(s1.id, '前端');

  const s1Chunks: PtyOutputChunk[] = [];
  const s2Chunks: PtyOutputChunk[] = [];
  const unsub1 = bridge.onOutput(s1.id, (chunk) => s1Chunks.push(chunk));
  const unsub2 = bridge.onOutput(s2.id, (chunk) => s2Chunks.push(chunk));

  await bridge.writeInput(s1.id, 'nudge --list\n');
  const listOut = s1Chunks.find((c) => c.line?.kind === 'stdout')?.line?.text ?? '';
  assert.match(listOut, /前端/);
  assert.match(listOut, /Session-2/);

  await bridge.writeInput(s1.id, 'nudge --to Session-2 联调接口准备好了\n');

  unsub1();
  unsub2();

  const injected = s2Chunks.find((c) => c.line?.kind === 'nudge-in')?.line;
  assert.ok(injected, 'Target session should receive an injected nudge-in line');
  assert.equal(injected.text, '[来自 前端 的消息]: 联调接口准备好了');

  const deliveryAck = s1Chunks.find((c) => c.line?.kind === 'nudge-out')?.line;
  assert.ok(deliveryAck, 'Sender session should receive a delivery confirmation');
  assert.match(deliveryAck.text, /Session-2/);
});

test('MockPtyBridge emits error for unknown nudge target and supports session lifecycle', async () => {
  const bridge = new MockPtyBridge(['Session-1']);
  const [s1] = bridge.listSessions();

  const received: PtyOutputChunk[] = [];
  bridge.onOutput(s1.id, (c) => received.push(c));

  await bridge.writeInput(s1.id, 'nudge --to 不存在 hello\n');
  assert.ok(received.some((c) => c.line?.kind === 'error'));

  const s2 = await bridge.createSession();
  assert.equal(s2.name, 'Session-2');

  await bridge.renameSession(s1.id, '前端');
  const s3 = await bridge.createSession();
  assert.equal(s3.name, 'Session-3');

  await bridge.closeSession(s2.id);
  assert.equal(bridge.listSessions().length, 2);
});
