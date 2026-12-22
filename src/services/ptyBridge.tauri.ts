import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { PtyBridge } from './ptyBridge';
import type { PtyOutputChunk, PtySession, TerminalLine } from '../types/terminal';

/**
 * Tauri v2 Desktop PTY Bridge Adapter
 * =============================================================================
 * 与 `src/services/ptyBridge.ts` 中的 `PtyBridge` 接口对齐，用于桌面运行时通过
 * Tauri v2 的 `invoke` / `listen` 与 `src-tauri` Rust 后端通信。
 *
 * 关键设计：
 * - 启动后只注册一次全局事件：`session:updated` 与 `pty:output`（payload 含 sessionId）。
 *   所有会话输出在事件层就被立即写入每会话 256 KB 的 chunk 缓冲，避免首帧提示符
 *   丢失、后台会话漏消息以及 pane 卸载重建期间的丢输出。
 * - 使用 chunk 队列（字符串数组）裁剪缓冲，不按字节硬切，避免切碎中文或 ANSI 序列。
 */

interface RawPtyOutputPayload {
  sessionId: string;
  data: string;
  timestamp: number;
}

interface RawSessionInfo {
  id: string;
  name: string;
  cwd: string;
  status: 'active' | 'closed';
  createdAt: number;
  lastOutputAt?: number;
}

export interface ExtendedTauriPtyBridge extends PtyBridge {
  /** 初始化时挂接全局事件并向 Rust 后端拉取已有会话 */
  hydrate(): Promise<PtySession[]>;
  /** 通知 Rust `portable-pty` 调整终端行列尺寸（内部按会话去重） */
  resizeSession(sessionId: string, cols: number, rows: number): Promise<void>;
  /** 订阅原始 PTY 输出（含 ANSI 序列）；先回放缓冲快照再接收实时流 */
  onRawOutput(sessionId: string, callback: (data: string) => void): () => void;
}

const MAX_BUFFER_CHARS = 256 * 1024;

interface SessionBuffer {
  chunks: string[];
  chars: number;
}

// 仅用于兼容旧的行式渲染/测试：去除常见 ANSI 转义序列
const ANSI_ESCAPE_REGEX =
  // eslint-disable-next-line no-control-regex
  /\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g;

function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_REGEX, '');
}

export class TauriPtyBridge implements ExtendedTauriPtyBridge {
  private sessions: PtySession[] = [];
  private histories = new Map<string, TerminalLine[]>();
  private buffers = new Map<string, SessionBuffer>();
  private rawListeners = new Map<string, Set<(data: string) => void>>();
  private sessionListeners = new Set<(sessions: PtySession[]) => void>();
  private lastSizes = new Map<string, { cols: number; rows: number }>();
  private globalUnlisten: UnlistenFn[] = [];
  private initPromise: Promise<void> | null = null;
  private lineSeq = 0;

  constructor() {
    // 仅在检测到 Tauri 运行时上下文时自动建立全局事件订阅
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      void this.ensureInitialized().catch(() => {
        // 初始化失败时由 hydrate()/调用方重试并显示错误
      });
    }
  }

  private nextLineId(): string {
    this.lineSeq += 1;
    return `tauri-line-${this.lineSeq}`;
  }

  private normalizeSession(raw: RawSessionInfo): PtySession {
    return {
      id: raw.id,
      name: raw.name,
      cwd: raw.cwd,
      status: raw.status,
      createdAt: raw.createdAt,
    };
  }

  private updateSessions(next: PtySession[]): void {
    this.sessions = next;
    for (const listener of this.sessionListeners) {
      listener(this.listSessions());
    }
  }

  private ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const unlistenSessions = await listen<RawSessionInfo[]>(
          'session:updated',
          (event) => {
            const normalized = event.payload.map((s) => this.normalizeSession(s));
            this.updateSessions(normalized);
          },
        );
        const unlistenOutput = await listen<RawPtyOutputPayload>(
          'pty:output',
          (event) => {
            this.handleRawOutput(event.payload);
          },
        );
        this.globalUnlisten.push(unlistenSessions, unlistenOutput);
      })();
      this.initPromise.catch(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  private getBuffer(sessionId: string): SessionBuffer {
    let buf = this.buffers.get(sessionId);
    if (!buf) {
      buf = { chunks: [], chars: 0 };
      this.buffers.set(sessionId, buf);
    }
    return buf;
  }

  private handleRawOutput(payload: RawPtyOutputPayload): void {
    const { sessionId, data } = payload;
    if (!data) return;

    // 1. 永远先写入 chunk 缓冲（即使当前没有任何窗格在显示该会话）
    const buf = this.getBuffer(sessionId);
    buf.chunks.push(data);
    buf.chars += data.length;
    while (buf.chars > MAX_BUFFER_CHARS && buf.chunks.length > 1) {
      const removed = buf.chunks.shift();
      buf.chars -= removed ? removed.length : 0;
    }

    // 2. 分发给当前订阅了该会话的终端窗格
    const listeners = this.rawListeners.get(sessionId);
    if (listeners) {
      for (const cb of listeners) {
        try {
          cb(data);
        } catch {
          // 单个监听者异常不影响其他窗格
        }
      }
    }

    // 3. 兼容旧行式接口的历史记录（非 xterm 路径/测试使用）
    const cleaned = stripAnsi(data).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (cleaned) {
      const isNudgeIncoming = cleaned.includes('[来自 ') && cleaned.includes(' 的消息]:');
      const line: TerminalLine = {
        id: this.nextLineId(),
        kind: isNudgeIncoming ? 'nudge-in' : 'stdout',
        text: cleaned.replace(/\n$/, ''),
        timestamp: Date.now(),
      };
      const prev = this.histories.get(sessionId) ?? [];
      this.histories.set(sessionId, [...prev.slice(-999), line]);
    }
  }

  async hydrate(): Promise<PtySession[]> {
    await this.ensureInitialized();
    const rawList = await invoke<RawSessionInfo[]>('pty_list_sessions');
    const normalized = rawList.map((s) => this.normalizeSession(s));
    this.updateSessions(normalized);
    return normalized;
  }

  listSessions(): PtySession[] {
    return this.sessions.map((s) => ({ ...s }));
  }

  getHistory(sessionId: string): TerminalLine[] {
    return [...(this.histories.get(sessionId) ?? [])];
  }

  onSessionsChange(callback: (sessions: PtySession[]) => void): () => void {
    this.sessionListeners.add(callback);
    void this.ensureInitialized().catch(() => {});
    return () => {
      this.sessionListeners.delete(callback);
    };
  }

  async createSession(name?: string, cwd?: string): Promise<PtySession> {
    await this.ensureInitialized();
    const raw = await invoke<RawSessionInfo>('pty_create_session', {
      name: name?.trim() || null,
      cwd: cwd?.trim() || null,
    });
    const session = this.normalizeSession(raw);
    if (!this.histories.has(session.id)) {
      this.histories.set(session.id, []);
    }
    this.getBuffer(session.id);
    if (!this.sessions.some((s) => s.id === session.id)) {
      this.updateSessions([...this.sessions, session]);
    }
    return session;
  }

  async closeSession(sessionId: string): Promise<void> {
    await invoke<void>('pty_close_session', { sessionId });
    this.histories.delete(sessionId);
    this.buffers.delete(sessionId);
    this.rawListeners.delete(sessionId);
    this.lastSizes.delete(sessionId);
    this.updateSessions(this.sessions.filter((s) => s.id !== sessionId));
  }

  async renameSession(sessionId: string, newName: string): Promise<PtySession> {
    const raw = await invoke<RawSessionInfo>('pty_rename_session', {
      sessionId,
      newName,
    });
    const updated = this.normalizeSession(raw);
    this.updateSessions(
      this.sessions.map((s) => (s.id === sessionId ? updated : s)),
    );
    return updated;
  }

  async writeInput(sessionId: string, data: string): Promise<void> {
    await invoke<void>('pty_write', { sessionId, data });
  }

  async resizeSession(sessionId: string, cols: number, rows: number): Promise<void> {
    const safeCols = Math.max(10, Math.floor(cols));
    const safeRows = Math.max(2, Math.floor(rows));
    const last = this.lastSizes.get(sessionId);
    if (last && last.cols === safeCols && last.rows === safeRows) {
      return;
    }
    this.lastSizes.set(sessionId, { cols: safeCols, rows: safeRows });
    try {
      await invoke<void>('pty_resize', {
        sessionId,
        cols: safeCols,
        rows: safeRows,
      });
    } catch (err) {
      // 失败时清掉记录，下次允许重试
      this.lastSizes.delete(sessionId);
      throw err;
    }
  }

  onRawOutput(sessionId: string, callback: (data: string) => void): () => void {
    let listeners = this.rawListeners.get(sessionId);
    if (!listeners) {
      listeners = new Set();
      this.rawListeners.set(sessionId, listeners);
    }
    listeners.add(callback);

    // 同步回放当前缓冲（chunk 粒度），随后继续接收实时事件
    const buf = this.buffers.get(sessionId);
    if (buf) {
      for (const chunk of buf.chunks) {
        try {
          callback(chunk);
        } catch {
          // ignore listener error during replay
        }
      }
    }

    return () => {
      const set = this.rawListeners.get(sessionId);
      if (!set) return;
      set.delete(callback);
      if (set.size === 0) {
        this.rawListeners.delete(sessionId);
      }
    };
  }

  onOutput(sessionId: string, callback: (chunk: PtyOutputChunk) => void): () => void {
    // 兼容旧的行式接口：把原始流按行拆成 TerminalLine
    let pending = '';
    let seen = false;
    return this.onRawOutput(sessionId, (rawData) => {
      // 首次回调是缓冲回放，历史已由 getHistory 提供，避免重复
      if (!seen) {
        seen = true;
        return;
      }
      pending += rawData;
      const cleaned = stripAnsi(pending);
      if (!cleaned.includes('\n') && cleaned.length < 4096) {
        return;
      }
      pending = '';
      const text = cleaned.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n$/, '');
      if (!text) return;
      const isNudgeIncoming = text.includes('[来自 ') && text.includes(' 的消息]:');
      const line: TerminalLine = {
        id: this.nextLineId(),
        kind: isNudgeIncoming ? 'nudge-in' : 'stdout',
        text,
        timestamp: Date.now(),
      };
      callback({ sessionId, type: 'line', line });
    });
  }

  dispose(): void {
    for (const fn of this.globalUnlisten) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    this.globalUnlisten = [];
    this.initPromise = null;
  }
}

export const tauriPtyBridge: ExtendedTauriPtyBridge = new TauriPtyBridge();
