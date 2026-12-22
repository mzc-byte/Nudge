import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { PtyBridge } from '../services/ptyBridge';
import type { ExtendedTauriPtyBridge } from '../services/ptyBridge.tauri';
import type {
  DragPayload,
  DropZone,
  PtySession,
  SplitDirection,
  TerminalLine,
} from '../types/terminal';
import { computeDropZone } from '../utils/layoutTree';
import { PaneHeader } from './PaneHeader';

interface TerminalPaneProps {
  paneId: string;
  session: PtySession | null;
  sessions: PtySession[];
  bridge: PtyBridge;
  rawTerminal: boolean;
  soleForSession: boolean;
  isFocused: boolean;
  canClose: boolean;
  activeDrag: DragPayload | null;
  onFocus: () => void;
  onSelectSession: (sessionId: string) => void;
  onCreateAndBindSession: () => void;
  onSplit: (direction: SplitDirection) => void;
  onClosePane: () => void;
  onDragStart: (payload: DragPayload) => void;
  onDragEnd: () => void;
  onDropOnPane: (targetPaneId: string, zone: DropZone, fallbackPayload?: DragPayload | null) => void;
}

const DROP_ZONE_OVERLAY: Record<DropZone, string> = {
  center: 'inset-2',
  left: 'inset-y-2 left-2 right-1/2',
  right: 'inset-y-2 left-1/2 right-2',
  top: 'inset-x-2 top-11 bottom-1/2',
  bottom: 'inset-x-2 top-1/2 bottom-2',
};

function getDropZoneLabel(zone: DropZone, dragKind: DragPayload['kind']): string {
  if (zone === 'center') {
    return dragKind === 'pane' ? '交换窗格位置' : '在此窗格打开';
  }
  switch (zone) {
    case 'left':
      return '拆分至左侧';
    case 'right':
      return '拆分至右侧';
    case 'top':
      return '拆分至上方';
    case 'bottom':
      return '拆分至下方';
  }
}

function parseDataTransferPayload(dataTransfer: DataTransfer): DragPayload | null {
  try {
    const raw = dataTransfer.getData('application/x-nudge-drag');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DragPayload;
    if (parsed && (parsed.kind === 'pane' || parsed.kind === 'session')) {
      return parsed;
    }
  } catch {
    // Ignore malformed drag payload
  }
  return null;
}

export function TerminalPane({
  paneId,
  session,
  sessions,
  bridge,
  rawTerminal,
  soleForSession,
  isFocused,
  canClose,
  activeDrag,
  onFocus,
  onSelectSession,
  onCreateAndBindSession,
  onSplit,
  onClosePane,
  onDragStart,
  onDragEnd,
  onDropOnPane,
}: TerminalPaneProps) {
  const [lines, setLines] = useState<TerminalLine[]>(() =>
    session ? bridge.getHistory(session.id) : [],
  );
  const [inputValue, setInputValue] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [hoverZone, setHoverZone] = useState<DropZone | null>(null);

  const paneRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isDraggingSelf = activeDrag?.kind === 'pane' && activeDrag.paneId === paneId;

  // Clear local hover overlay when global drag ends
  useEffect(() => {
    if (!activeDrag) {
      setHoverZone(null);
    }
  }, [activeDrag]);

  // Sync terminal buffer & subscribe to PTY output stream whenever bound session changes
  // (browser Mock branch 使用逐行渲染；Tauri 桌面分支由 XtermTerminal 直接消费原始流)
  useEffect(() => {
    if (!session || rawTerminal) {
      setLines([]);
      return;
    }

    setLines(bridge.getHistory(session.id));
    const unsubscribe = bridge.onOutput(session.id, (chunk) => {
      if (chunk.type === 'clear') {
        setLines([]);
      } else if (chunk.type === 'line' && chunk.line) {
        setLines((prev) => [...prev, chunk.line!]);
      }
    });

    return unsubscribe;
  }, [bridge, session?.id, rawTerminal]);

  // Auto-scroll to bottom when new output arrives
  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lines]);

  // Focus input when this pane becomes the active pane
  useEffect(() => {
    if (isFocused && session && inputRef.current) {
      const active = document.activeElement;
      const isEditingElsewhere =
        active instanceof HTMLInputElement && active !== inputRef.current;
      if (!isEditingElsewhere) {
        inputRef.current.focus();
      }
    }
  }, [isFocused, session?.id]);

  const handleViewportClick = () => {
    onFocus();
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) {
      return;
    }
    inputRef.current?.focus();
  };

  const handleDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (isDraggingSelf) return;
    const hasNudgeDrag =
      Boolean(activeDrag) || e.dataTransfer.types.includes('application/x-nudge-drag');
    if (!hasNudgeDrag) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = paneRef.current?.getBoundingClientRect();
    if (!rect) return;
    const zone = computeDropZone(rect, e.clientX, e.clientY);
    if (zone !== hoverZone) {
      setHoverZone(zone);
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLElement>) => {
    const related = e.relatedTarget as Node | null;
    if (related && paneRef.current?.contains(related)) {
      return;
    }
    setHoverZone(null);
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    const rect = paneRef.current?.getBoundingClientRect();
    const zone =
      hoverZone ?? (rect ? computeDropZone(rect, e.clientX, e.clientY) : 'center');
    setHoverZone(null);

    const fallbackPayload = parseDataTransferPayload(e.dataTransfer);
    const effective = activeDrag ?? fallbackPayload;
    if (!effective) return;
    if (effective.kind === 'pane' && effective.paneId === paneId) return;

    onDropOnPane(paneId, zone, fallbackPayload);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;

    const command = inputValue;
    setInputValue('');
    setHistoryIndex(-1);

    if (command.trim()) {
      setCmdHistory((prev) => [command, ...prev.slice(0, 99)]);
    }

    await bridge.writeInput(session.id, `${command}\n`);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (cmdHistory.length === 0) return;
      e.preventDefault();
      const nextIdx = Math.min(historyIndex + 1, cmdHistory.length - 1);
      setHistoryIndex(nextIdx);
      setInputValue(cmdHistory[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      if (historyIndex === -1) return;
      e.preventDefault();
      const nextIdx = historyIndex - 1;
      setHistoryIndex(nextIdx);
      setInputValue(nextIdx === -1 ? '' : cmdHistory[nextIdx]);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      if (session) {
        void bridge.writeInput(session.id, 'clear\n');
      }
    }
  };

  return (
    <section
      ref={paneRef}
      data-testid={`terminal-pane-${paneId}`}
      data-session-id={session?.id ?? ''}
      data-focused={isFocused ? 'true' : 'false'}
      onMouseDown={onFocus}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      aria-label={session ? `终端窗格 ${session.name}` : '空白终端窗格'}
      className={`h-full w-full flex flex-col bg-[#0B0D11] overflow-hidden relative transition-opacity ${
        isFocused ? 'ring-1 ring-inset ring-[#38BDF8]/30' : ''
      } ${isDraggingSelf ? 'opacity-60' : ''}`}
    >
      <PaneHeader
        paneId={paneId}
        currentSession={session}
        sessions={sessions}
        isFocused={isFocused}
        canClose={canClose}
        onSelectSession={onSelectSession}
        onCreateAndBindSession={onCreateAndBindSession}
        onSplit={onSplit}
        onClosePane={onClosePane}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      />

      {hoverZone && !isDraggingSelf && (
        <div
          data-testid={`drop-preview-${paneId}`}
          data-drop-zone={hoverZone}
          className={`pointer-events-none absolute z-30 rounded-md bg-[#38BDF8]/12 border border-[#38BDF8]/70 flex items-center justify-center transition-all duration-100 ${DROP_ZONE_OVERLAY[hoverZone]}`}
        >
          <span className="px-2.5 py-1 rounded bg-[#0E1622]/90 border border-[#38BDF8]/40 text-xs font-medium text-[#E6EDF3] whitespace-nowrap">
            {getDropZoneLabel(hoverZone, activeDrag?.kind ?? 'pane')}
          </span>
        </div>
      )}

      {!session ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-xs font-mono text-[#7D8590]">当前窗格未绑定终端会话</p>
          <button
            type="button"
            onClick={onCreateAndBindSession}
            className="h-8 px-3 rounded-md bg-[#161B23] hover:bg-[#1D2430] border border-[#262E3B] hover:border-[#38BDF8]/50 text-xs font-medium text-[#E6EDF3] flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>新建会话</span>
          </button>
        </div>
      ) : rawTerminal ? (
        <XtermTerminal
          session={session}
          bridge={bridge}
          isFocused={isFocused}
          soleForSession={soleForSession}
          onFocus={onFocus}
        />
      ) : (
        <div
          ref={scrollRef}
          onClick={handleViewportClick}
          className="flex-1 overflow-y-auto nudge-scroll px-3.5 py-2.5 font-mono text-[13px] leading-[1.6] tracking-[0.01em] cursor-text"
        >
          {/* Output Stream */}
          <div className="flex flex-col gap-1">
            {lines.map((line) => (
              <TerminalLineView key={line.id} line={line} />
            ))}
          </div>

          {/* Live PowerShell Prompt Input */}
          <form onSubmit={handleSubmit} className="mt-1 flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 select-none text-[13px]">
              <span className="text-[#58A6FF] font-medium">PS</span>{' '}
              <span className="text-[#8B949E]">{session.cwd}</span>
              <span className="text-[#6E7681]">&gt;</span>
            </span>
            <input
              ref={inputRef}
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onFocus={onFocus}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              aria-label={`终端输入 ${session.name}`}
              className="flex-1 min-w-0 bg-transparent text-[#F0F6FC] caret-[#38BDF8] outline-none text-[13px] font-mono placeholder:text-[#484F58]"
              placeholder=""
            />
          </form>
        </div>
      )}
    </section>
  );
}

function TerminalLineView({ line }: { line: TerminalLine }) {
  if (line.kind === 'command') {
    const promptParts = line.prompt?.match(/^PS\s+(.*)>$/);
    return (
      <div className="whitespace-pre-wrap break-words">
        {promptParts ? (
          <span className="select-none mr-1.5">
            <span className="text-[#58A6FF] font-medium">PS</span>{' '}
            <span className="text-[#8B949E]">{promptParts[1]}</span>
            <span className="text-[#6E7681]">&gt;</span>
          </span>
        ) : (
          line.prompt && <span className="text-[#8B949E] mr-1.5">{line.prompt}</span>
        )}
        <span className="text-[#F0F6FC]">{line.text}</span>
      </div>
    );
  }

  if (line.kind === 'banner') {
    return (
      <div className="text-[#7D8590] text-[12px] whitespace-pre-wrap break-words">
        {line.text}
      </div>
    );
  }

  if (line.kind === 'nudge-in') {
    const prefixEnd = line.text.indexOf(']: ');
    const hasPrefix = prefixEnd !== -1;
    return (
      <div
        data-line-kind="nudge-in"
        className="my-0.5 px-2.5 py-1 rounded bg-[#102030] border border-[#1E3A54] text-[#F0F6FC] whitespace-pre-wrap break-words"
      >
        {hasPrefix ? (
          <>
            <span className="text-[#38BDF8] font-medium">
              {line.text.slice(0, prefixEnd + 2)}
            </span>{' '}
            <span>{line.text.slice(prefixEnd + 3)}</span>
          </>
        ) : (
          line.text
        )}
      </div>
    );
  }

  if (line.kind === 'nudge-out') {
    return (
      <div className="text-[#4ADE80] text-[12px] whitespace-pre-wrap break-words">
        {line.text}
      </div>
    );
  }

  if (line.kind === 'system') {
    return (
      <div className="text-[#38BDF8] text-[12px] whitespace-pre-wrap break-words">
        {line.text}
      </div>
    );
  }

  if (line.kind === 'error') {
    return (
      <div className="text-[#F87171] whitespace-pre-wrap break-words">{line.text}</div>
    );
  }

  return (
    <div className="text-[#C9D1D9] whitespace-pre-wrap break-words tabular-nums">
      {line.text}
    </div>
  );
}

interface XtermTerminalProps {
  session: PtySession;
  bridge: PtyBridge;
  isFocused: boolean;
  soleForSession: boolean;
  onFocus: () => void;
}

const XTERM_THEME = {
  background: '#0B0D11',
  foreground: '#E6EDF3',
  cursor: '#38BDF8',
  cursorAccent: '#0B0D11',
  selectionBackground: '#1F6FEB66',
  black: '#484F58',
  red: '#FF7B72',
  green: '#3FB950',
  yellow: '#D29922',
  blue: '#58A6FF',
  magenta: '#BC8CFF',
  cyan: '#39C5CF',
  white: '#B1BAC4',
  brightBlack: '#6E7681',
  brightRed: '#FFA198',
  brightGreen: '#56D364',
  brightYellow: '#E3B341',
  brightBlue: '#79C0FF',
  brightMagenta: '#D2A8FF',
  brightCyan: '#56D4DD',
  brightWhite: '#F0F6FC',
};

function XtermTerminal({
  session,
  bridge,
  isFocused,
  soleForSession,
  onFocus,
}: XtermTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const allowResizeRef = useRef(isFocused || soleForSession);
  allowResizeRef.current = isFocused || soleForSession;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      fontFamily: "'JetBrains Mono', 'Cascadia Mono', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.3,
      cursorBlink: true,
      scrollback: 5000,
      convertEol: false,
      theme: XTERM_THEME,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    termRef.current = term;
    fitRef.current = fitAddon;

    const extBridge = bridge as Partial<ExtendedTauriPtyBridge>;
    let disposed = false;
    let fitTimer: number | null = null;

    const sendResizeIfAllowed = () => {
      if (disposed) return;
      if (typeof extBridge.resizeSession !== 'function') return;
      if (!allowResizeRef.current) return;
      void extBridge.resizeSession(session.id, term.cols, term.rows).catch(() => {});
    };

    const fitAndMaybeResize = (forceSend: boolean) => {
      if (disposed) return;
      try {
        fitAddon.fit();
      } catch {
        // 容器尺寸尚未就绪时忽略
      }
      if (forceSend || allowResizeRef.current) {
        sendResizeIfAllowed();
      }
    };

    // 首帧布局完成后适配一次，并把尺寸同步给 PTY
    requestAnimationFrame(() => fitAndMaybeResize(true));

    const resizeObserver = new ResizeObserver(() => {
      if (fitTimer !== null) window.clearTimeout(fitTimer);
      fitTimer = window.setTimeout(() => {
        fitTimer = null;
        fitAndMaybeResize(false);
      }, 100);
    });
    resizeObserver.observe(container);

    // 原始输出流（先回放 256KB 缓冲快照，再持续接收实时事件）
    const unsubscribeOutput = extBridge.onRawOutput
      ? extBridge.onRawOutput(session.id, (data) => {
          if (!disposed) term.write(data);
        })
      : () => {};

    // 键盘、输入法、方向键、Ctrl+C 等原始输入原样透传给 PTY
    const dataDisposable = term.onData((data) => {
      void bridge.writeInput(session.id, data).catch(() => {});
    });

    const copyText = async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } catch {
          // ignore
        }
        ta.remove();
      }
    };

    const pasteText = async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          await bridge.writeInput(session.id, text);
        }
      } catch {
        // 没有剪贴板读取权限时忽略
      }
    };

    // Windows Terminal 风格快捷键：
    // - Ctrl+Shift+C 复制选区；Ctrl+Shift+V 粘贴
    // - Ctrl+C 有选区时复制并清空选区，无选区时透传为 SIGINT
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const key = event.key.toLowerCase();
      const ctrlOrMeta = event.ctrlKey || event.metaKey;
      if (ctrlOrMeta && event.shiftKey && key === 'c') {
        event.preventDefault();
        const sel = term.getSelection();
        if (sel) void copyText(sel);
        return false;
      }
      if (ctrlOrMeta && event.shiftKey && key === 'v') {
        event.preventDefault();
        void pasteText();
        return false;
      }
      if (event.ctrlKey && !event.shiftKey && !event.altKey && key === 'c') {
        const sel = term.getSelection();
        if (sel) {
          event.preventDefault();
          void copyText(sel);
          term.clearSelection();
          return false;
        }
      }
      return true;
    });

    // 右键：有选区复制，无选区粘贴
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      const sel = term.getSelection();
      if (sel) {
        void copyText(sel);
        term.clearSelection();
      } else {
        void pasteText();
      }
    };
    container.addEventListener('contextmenu', handleContextMenu);

    return () => {
      disposed = true;
      if (fitTimer !== null) window.clearTimeout(fitTimer);
      resizeObserver.disconnect();
      unsubscribeOutput();
      dataDisposable.dispose();
      container.removeEventListener('contextmenu', handleContextMenu);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [bridge, session.id]);

  // 成为活动窗格时把键盘焦点交给终端（不抢侧边栏改名输入框）
  useEffect(() => {
    if (!isFocused) return;
    const term = termRef.current;
    if (!term) return;
    const active = document.activeElement;
    const isEditingElsewhere =
      active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
    if (!isEditingElsewhere) {
      term.focus();
    }
  }, [isFocused, session.id]);

  // 成为焦点窗格或成为该会话唯一窗格时，重新适配并同步 PTY 尺寸
  useEffect(() => {
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (!term || !fitAddon) return;
    if (!(isFocused || soleForSession)) return;
    try {
      fitAddon.fit();
    } catch {
      return;
    }
    const extBridge = bridge as Partial<ExtendedTauriPtyBridge>;
    if (typeof extBridge.resizeSession === 'function') {
      void extBridge.resizeSession(session.id, term.cols, term.rows).catch(() => {});
    }
  }, [bridge, isFocused, soleForSession, session.id]);

  return (
    <div
      ref={containerRef}
      data-testid={`xterm-${session.id}`}
      onMouseDown={onFocus}
      onClick={onFocus}
      className="nudge-xterm-container flex-1 min-h-0 min-w-0 overflow-hidden bg-[#0B0D11]"
    />
  );
}
