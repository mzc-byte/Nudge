import type { PtyOutputChunk, PtySession, TerminalLine, TerminalLineKind } from '../types/terminal';

/**
 * PTY Bridge Abstraction Layer
 * -----------------------------------------------------------------------------
 * All communication with underlying pseudo-terminals flows through this interface.
 *
 * When migrating to Tauri v2 desktop runtime:
 *   - createSession  -> invoke<PtySession>('pty_create_session', { name })
 *   - closeSession   -> invoke<void>('pty_close_session', { sessionId })
 *   - renameSession  -> invoke<PtySession>('pty_rename_session', { sessionId, newName })
 *   - writeInput     -> invoke<void>('pty_write_input', { sessionId, data })
 *   - onOutput       -> listen<PtyOutputChunk>(`pty://output/${sessionId}`, handler)
 *   - onSessionsChange -> listen<PtySession[]>('pty://sessions', handler)
 */
export interface PtyBridge {
  createSession(name?: string, cwd?: string): Promise<PtySession>;
  closeSession(sessionId: string): Promise<void>;
  renameSession(sessionId: string, newName: string): Promise<PtySession>;
  writeInput(sessionId: string, data: string): Promise<void>;
  onOutput(sessionId: string, callback: (chunk: PtyOutputChunk) => void): () => void;

  // Synchronous / subscription helpers for React state hydration
  listSessions(): PtySession[];
  getHistory(sessionId: string): TerminalLine[];
  onSessionsChange(callback: (sessions: PtySession[]) => void): () => void;
}

export type ParsedNudgeCommand =
  | { type: 'rename'; newName: string }
  | { type: 'nudge-list' }
  | { type: 'nudge-to'; targetName: string; message: string }
  | { type: 'nudge-help' }
  | { type: 'nudge-error'; error: string }
  | { type: 'shell'; raw: string };

/**
 * Pure parser for Nudge control commands (`/rename`, `nudge --list`, `nudge --to`).
 * Extracted for fast unit testing and clean reuse across mock or Tauri adapters.
 */
export function parseTerminalCommand(rawInput: string): ParsedNudgeCommand {
  const trimmed = rawInput.trim();

  // 1. Intercept `/rename <新名称>` (Claude Code / Codex) and `/name <新名称>` (pi)
  if (
    trimmed === '/rename' ||
    trimmed.startsWith('/rename ') ||
    trimmed === '/name' ||
    trimmed.startsWith('/name ')
  ) {
    const isNameCmd = trimmed === '/name' || trimmed.startsWith('/name ');
    const newName = trimmed.slice(isNameCmd ? '/name'.length : '/rename'.length).trim();
    if (!newName) {
      return {
        type: 'nudge-error',
        error: `用法: ${isNameCmd ? '/name' : '/rename'} <新名称>  例如: ${isNameCmd ? '/name' : '/rename'} 前端`,
      };
    }
    return { type: 'rename', newName };
  }

  // 2. Intercept `nudge ...`
  if (trimmed === 'nudge' || trimmed.startsWith('nudge ')) {
    const rest = trimmed.slice('nudge'.length).trim();
    if (!rest || rest === '--help' || rest === '-h') {
      return { type: 'nudge-help' };
    }
    if (rest === '--list' || rest === '-l') {
      return { type: 'nudge-list' };
    }
    if (rest === '--to' || rest.startsWith('--to ')) {
      const afterTo = rest.slice('--to'.length).trim();
      if (!afterTo) {
        return {
          type: 'nudge-error',
          error: '用法: nudge --to <目标会话名> <消息内容>',
        };
      }

      // Support quoted target name ("Session 1" msg) or unquoted single token (Session-2 msg)
      let targetName = '';
      let message = '';
      if (afterTo.startsWith('"') || afterTo.startsWith("'")) {
        const quote = afterTo[0];
        const closingIdx = afterTo.indexOf(quote, 1);
        if (closingIdx === -1) {
          return { type: 'nudge-error', error: '目标会话名引号未闭合。' };
        }
        targetName = afterTo.slice(1, closingIdx).trim();
        message = afterTo.slice(closingIdx + 1).trim();
      } else {
        const firstSpace = afterTo.search(/\s/);
        if (firstSpace === -1) {
          targetName = afterTo;
          message = '';
        } else {
          targetName = afterTo.slice(0, firstSpace).trim();
          message = afterTo.slice(firstSpace).trim();
        }
      }

      if (!targetName) {
        return { type: 'nudge-error', error: '请指定目标会话名称。' };
      }
      if (!message) {
        return {
          type: 'nudge-error',
          error: `请提供发送给 "${targetName}" 的消息内容。用法: nudge --to ${targetName} <消息>`,
        };
      }
      return { type: 'nudge-to', targetName, message };
    }

    return {
      type: 'nudge-error',
      error: `未知参数 "${rest}"。可用指令: nudge --list | nudge --to <目标名> <消息>`,
    };
  }

  return { type: 'shell', raw: trimmed };
}

interface InternalSessionState {
  session: PtySession;
  history: TerminalLine[];
}

export class MockPtyBridge implements PtyBridge {
  private sessions = new Map<string, InternalSessionState>();
  private outputListeners = new Map<string, Set<(chunk: PtyOutputChunk) => void>>();
  private sessionListeners = new Set<(sessions: PtySession[]) => void>();
  private sessionSeq = 0;
  private defaultNameSeq = 0;
  private lineSeq = 0;

  constructor(initialNames: string[] = ['Session-1', 'Session-2']) {
    for (const name of initialNames) {
      this.createSessionSync(name);
    }
    this.defaultNameSeq = Math.max(this.defaultNameSeq, initialNames.length);
  }

  private nextLineId(): string {
    this.lineSeq += 1;
    return `line-${this.lineSeq}`;
  }

  private getUniqueDefaultName(): string {
    const existing = new Set(Array.from(this.sessions.values()).map((s) => s.session.name));
    do {
      this.defaultNameSeq += 1;
    } while (existing.has(`Session-${this.defaultNameSeq}`));
    return `Session-${this.defaultNameSeq}`;
  }

  private createSessionSync(requestedName?: string, requestedCwd?: string): PtySession {
    this.sessionSeq += 1;
    const id = `pty-${this.sessionSeq}`;
    const trimmed = requestedName?.trim();
    const name = trimmed && trimmed.length > 0 ? trimmed : this.getUniqueDefaultName();
    const cwd = requestedCwd?.trim() || 'C:\\Users\\dev\\nudge';
    const now = Date.now();
    const session: PtySession = {
      id,
      name,
      cwd,
      status: 'active',
      createdAt: now,
    };

    const bannerLines: TerminalLine[] = [
      {
        id: this.nextLineId(),
        kind: 'banner',
        text: 'PowerShell 7.4.6 · Nudge PTY',
        timestamp: now,
      },
      {
        id: this.nextLineId(),
        kind: 'banner',
        text: '输入 help 查看可用指令 · /rename <名称> · nudge --list · nudge --to <目标> <消息>',
        timestamp: now,
      },
    ];

    this.sessions.set(id, {
      session,
      history: bannerLines,
    });

    return session;
  }

  private notifySessionsChange(): void {
    const snapshot = this.listSessions();
    for (const listener of this.sessionListeners) {
      listener(snapshot);
    }
  }

  private emitLine(
    sessionId: string,
    kind: TerminalLineKind,
    text: string,
    extra?: { prompt?: string; sender?: string },
  ): void {
    const state = this.sessions.get(sessionId);
    if (!state) return;

    const line: TerminalLine = {
      id: this.nextLineId(),
      kind,
      text,
      prompt: extra?.prompt,
      sender: extra?.sender,
      timestamp: Date.now(),
    };
    state.history = [...state.history, line];

    const chunk: PtyOutputChunk = { sessionId, type: 'line', line };
    const listeners = this.outputListeners.get(sessionId);
    if (listeners) {
      for (const cb of listeners) {
        cb(chunk);
      }
    }
  }

  private emitClear(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.history = [];
    const chunk: PtyOutputChunk = { sessionId, type: 'clear' };
    const listeners = this.outputListeners.get(sessionId);
    if (listeners) {
      for (const cb of listeners) {
        cb(chunk);
      }
    }
  }

  listSessions(): PtySession[] {
    return Array.from(this.sessions.values()).map((entry) => ({ ...entry.session }));
  }

  getHistory(sessionId: string): TerminalLine[] {
    const state = this.sessions.get(sessionId);
    return state ? [...state.history] : [];
  }

  onSessionsChange(callback: (sessions: PtySession[]) => void): () => void {
    this.sessionListeners.add(callback);
    return () => {
      this.sessionListeners.delete(callback);
    };
  }

  onOutput(sessionId: string, callback: (chunk: PtyOutputChunk) => void): () => void {
    let listeners = this.outputListeners.get(sessionId);
    if (!listeners) {
      listeners = new Set();
      this.outputListeners.set(sessionId, listeners);
    }
    listeners.add(callback);
    return () => {
      listeners?.delete(callback);
      if (listeners && listeners.size === 0) {
        this.outputListeners.delete(sessionId);
      }
    };
  }

  async createSession(name?: string, cwd?: string): Promise<PtySession> {
    const session = this.createSessionSync(name, cwd);
    this.notifySessionsChange();
    return { ...session };
  }

  async closeSession(sessionId: string): Promise<void> {
    if (!this.sessions.has(sessionId)) return;
    this.sessions.delete(sessionId);
    this.outputListeners.delete(sessionId);
    this.notifySessionsChange();
  }

  async renameSession(sessionId: string, newName: string): Promise<PtySession> {
    const state = this.sessions.get(sessionId);
    if (!state) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const clean = newName.trim();
    if (!clean) {
      return { ...state.session };
    }
    state.session = { ...state.session, name: clean };
    this.notifySessionsChange();
    return { ...state.session };
  }

  async writeInput(sessionId: string, data: string): Promise<void> {
    const state = this.sessions.get(sessionId);
    if (!state) return;

    const cleanInput = data.replace(/\r?\n$/, '');
    const prompt = `PS ${state.session.cwd}>`;

    // Always echo the user's command line into the stream
    this.emitLine(sessionId, 'command', cleanInput, { prompt });

    if (!cleanInput.trim()) {
      return;
    }

    const parsed = parseTerminalCommand(cleanInput);

    switch (parsed.type) {
      case 'rename': {
        const previousName = state.session.name;
        await this.renameSession(sessionId, parsed.newName);
        this.emitLine(
          sessionId,
          'system',
          `会话已重命名: ${previousName} -> ${parsed.newName}`,
        );
        return;
      }

      case 'nudge-list': {
        const all = this.listSessions();
        const header = `在线会话 (${all.length}):`;
        const rows = all.map((s) => {
          const marker = s.id === sessionId ? '*' : ' ';
          return `  ${marker} ${s.name.padEnd(18, ' ')}  ${s.id.padEnd(8, ' ')}  online`;
        });
        this.emitLine(sessionId, 'stdout', [header, ...rows].join('\n'));
        return;
      }

      case 'nudge-to': {
        const all = this.listSessions();
        const exact = all.find((s) => s.name === parsed.targetName);
        const fallback =
          exact ??
          all.find((s) => s.name.toLowerCase() === parsed.targetName.toLowerCase());

        if (!fallback) {
          this.emitLine(
            sessionId,
            'error',
            `找不到目标会话 "${parsed.targetName}"。请运行 nudge --list 查看在线会话。`,
          );
          return;
        }

        const senderName = state.session.name;
        const formatted = `[来自 ${senderName} 的消息]: ${parsed.message}`;
        this.emitLine(fallback.id, 'nudge-in', formatted, { sender: senderName });

        if (fallback.id !== sessionId) {
          this.emitLine(
            sessionId,
            'nudge-out',
            `已发送至 ${fallback.name}: ${parsed.message}`,
          );
        }
        return;
      }

      case 'nudge-help': {
        this.emitLine(
          sessionId,
          'stdout',
          [
            'Nudge CLI 快捷指令:',
            '  /rename <新名称>               实时重命名当前会话（同步侧边栏与标题栏）',
            '  nudge --list                   列出当前所有在线会话',
            '  nudge --to <目标名> <消息>      向目标会话终端流注入消息',
            '  clear / cls                    清空当前终端屏幕',
            '  pwd / ls / echo / whoami       基础 PowerShell 模拟命令',
          ].join('\n'),
        );
        return;
      }

      case 'nudge-error': {
        this.emitLine(sessionId, 'error', parsed.error);
        return;
      }

      case 'shell': {
        this.executeMockPowerShell(sessionId, parsed.raw);
      }
    }
  }

  private executeMockPowerShell(sessionId: string, raw: string): void {
    const state = this.sessions.get(sessionId);
    if (!state) return;

    const [cmdToken, ...args] = raw.split(/\s+/);
    const cmd = cmdToken.toLowerCase();
    const argText = raw.slice(cmdToken.length).trim();

    if (cmd === 'clear' || cmd === 'cls') {
      this.emitClear(sessionId);
      return;
    }

    if (cmd === 'help' || cmd === '?') {
      this.emitLine(
        sessionId,
        'stdout',
        [
          '可用命令:',
          '  /rename <新名称>               实时重命名当前会话',
          '  nudge --list                   列出所有在线会话',
          '  nudge --to <目标名> <消息>      向目标会话注入消息',
          '  ls / dir                       列出当前目录',
          '  pwd / cd <路径>                查看或切换工作目录',
          '  echo <文本>                    输出文本',
          '  whoami / date / clear          系统信息与清屏',
        ].join('\n'),
      );
      return;
    }

    if (cmd === 'pwd') {
      this.emitLine(sessionId, 'stdout', `\nPath\n----\n${state.session.cwd}`);
      return;
    }

    if (cmd === 'cd' || cmd === 'set-location') {
      const target = argText.replace(/^["']|["']$/g, '');
      if (!target || target === '~') {
        state.session = { ...state.session, cwd: 'C:\\Users\\dev\\nudge' };
      } else if (target === '..') {
        const parts = state.session.cwd.split('\\');
        if (parts.length > 2) {
          parts.pop();
          state.session = { ...state.session, cwd: parts.join('\\') };
        }
      } else if (/^[A-Za-z]:\\/.test(target)) {
        state.session = { ...state.session, cwd: target };
      } else {
        const cleanSeg = target.replace(/^\\+/, '').replace(/\//g, '\\');
        state.session = {
          ...state.session,
          cwd: `${state.session.cwd}\\${cleanSeg}`,
        };
      }
      this.notifySessionsChange();
      return;
    }

    if (cmd === 'ls' || cmd === 'dir' || cmd === 'get-childitem') {
      this.emitLine(
        sessionId,
        'stdout',
        [
          `    Directory: ${state.session.cwd}`,
          '',
          'Mode                 LastWriteTime         Length Name',
          '----                 -------------         ------ ----',
          'd----          2026/12/21    23:40                src',
          'd----          2026/12/21    23:40                src-tauri',
          '-a---          2026/12/21    23:42           1420 package.json',
          '-a---          2026/12/21    23:42            612 tsconfig.json',
          '-a---          2026/12/21    23:42           3840 README.md',
        ].join('\n'),
      );
      return;
    }

    if (cmd === 'echo' || cmd === 'write-output') {
      this.emitLine(sessionId, 'stdout', argText.replace(/^["']|["']$/g, ''));
      return;
    }

    if (cmd === 'whoami') {
      this.emitLine(sessionId, 'stdout', `nudge-workstation\\dev (${state.session.name})`);
      return;
    }

    if (cmd === 'date' || cmd === 'get-date') {
      this.emitLine(sessionId, 'stdout', new Date().toLocaleString('zh-CN'));
      return;
    }

    if (args.length >= 0) {
      this.emitLine(sessionId, 'stdout', `[mock-pty:${state.session.name}] 执行完成: ${raw}`);
    }
  }
}

/**
 * Browser preview mock singleton (kept for AI Studio / `vite dev` preview and unit tests).
 * Desktop runtime bridge selection lives in `src/services/bridge.ts`.
 */
export const mockPtyBridge: PtyBridge = new MockPtyBridge(['Session-1', 'Session-2']);

/** @deprecated use `mockPtyBridge` or `ptyBridge` from `src/services/bridge.ts` */
export const ptyBridge: PtyBridge = mockPtyBridge;
