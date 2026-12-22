import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Columns2, GripVertical, Plus, Rows2, X } from 'lucide-react';
import type { DragPayload, PtySession, SplitDirection } from '../types/terminal';

interface PaneHeaderProps {
  paneId: string;
  currentSession: PtySession | null;
  sessions: PtySession[];
  isFocused: boolean;
  canClose: boolean;
  onSelectSession: (sessionId: string) => void;
  onCreateAndBindSession: () => void;
  onSplit: (direction: SplitDirection) => void;
  onClosePane: () => void;
  onDragStart: (payload: DragPayload) => void;
  onDragEnd: () => void;
}

export function PaneHeader({
  paneId,
  currentSession,
  sessions,
  isFocused,
  canClose,
  onSelectSession,
  onCreateAndBindSession,
  onSplit,
  onClosePane,
  onDragStart,
  onDragEnd,
}: PaneHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const sessionLabel = currentSession ? currentSession.name : '未绑定会话';

  const handleDragStart = (event: React.DragEvent<HTMLDivElement>) => {
    if (menuOpen) {
      event.preventDefault();
      return;
    }
    const payload: DragPayload = {
      kind: 'pane',
      paneId,
      sessionId: currentSession?.id ?? null,
    };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-nudge-drag', JSON.stringify(payload));
    event.dataTransfer.setData('text/plain', sessionLabel);
    onDragStart(payload);
  };

  return (
    <div
      data-testid={`pane-header-${paneId}`}
      draggable={!menuOpen}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      title="拖动标题栏可移动、交换或重新分屏"
      className={`h-9 px-2 border-b flex items-center justify-between gap-2 shrink-0 select-none transition-colors relative cursor-grab active:cursor-grabbing ${
        isFocused
          ? 'bg-[#141922] border-[#253042]'
          : 'bg-[#111419] border-[#1C212B]'
      }`}
    >
      {isFocused && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-[#38BDF8]/80"
        />
      )}
      {/* Drag Grip + Session Selector Dropdown */}
      <div ref={menuContainerRef} className="relative min-w-0 flex items-center gap-0.5">
        <GripVertical
          aria-hidden="true"
          className="w-3.5 h-3.5 text-[#484F58] shrink-0 pointer-events-none"
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((prev) => !prev);
          }}
          aria-haspopup="listbox"
          aria-expanded={menuOpen}
          aria-label={`切换窗格会话，当前 ${sessionLabel}`}
          className={`h-6 max-w-[200px] px-1.5 rounded flex items-center gap-1.5 text-xs font-mono transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8] ${
            isFocused
              ? 'text-[#F0F6FC] hover:bg-[#1E2634]'
              : 'text-[#9DA7B3] hover:bg-[#181D26] hover:text-[#E6EDF3]'
          }`}
        >
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              currentSession ? 'bg-[#22C55E]' : 'bg-[#6E7681]'
            }`}
          />
          <span className="truncate">{sessionLabel}</span>
          <ChevronDown className="w-3 h-3 text-[#7D8590] shrink-0" />
        </button>

        {menuOpen && (
          <div
            role="listbox"
            aria-label="选择终端会话"
            className="absolute left-0 top-full mt-1 w-48 py-1 rounded-md bg-[#161B23] border border-[#2A3342] shadow-xl shadow-black/50 z-40"
          >
            {sessions.length === 0 ? (
              <div className="px-2.5 py-1.5 text-xs text-[#7D8590]">暂无在线会话</div>
            ) : (
              sessions.map((s) => {
                const selected = s.id === currentSession?.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectSession(s.id);
                      setMenuOpen(false);
                    }}
                    className={`w-full px-2.5 py-1.5 text-left text-xs font-mono flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#1F2937] text-[#F0F6FC]'
                        : 'text-[#C9D1D9] hover:bg-[#1C232F] hover:text-[#F0F6FC]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
                      <span className="truncate">{s.name}</span>
                    </span>
                    {selected && <Check className="w-3 h-3 text-[#38BDF8] shrink-0" />}
                  </button>
                );
              })
            )}

            <div className="my-1 border-t border-[#232B38]" />

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateAndBindSession();
                setMenuOpen(false);
              }}
              className="w-full px-2.5 py-1.5 text-left text-xs text-[#38BDF8] hover:bg-[#1C232F] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span>新建并切换会话</span>
            </button>
          </div>
        )}
      </div>

      {/* Pane Split & Close Controls */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSplit('horizontal');
          }}
          aria-label={`水平拆分窗格 ${sessionLabel}`}
          title="水平拆分（左右）"
          className="w-6 h-6 rounded flex items-center justify-center text-[#7D8590] hover:text-[#E6EDF3] hover:bg-[#1E2634] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
        >
          <Columns2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSplit('vertical');
          }}
          aria-label={`垂直拆分窗格 ${sessionLabel}`}
          title="垂直拆分（上下）"
          className="w-6 h-6 rounded flex items-center justify-center text-[#7D8590] hover:text-[#E6EDF3] hover:bg-[#1E2634] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
        >
          <Rows2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          disabled={!canClose}
          onClick={(e) => {
            e.stopPropagation();
            onClosePane();
          }}
          aria-label={`关闭窗格 ${sessionLabel}`}
          title={canClose ? '关闭窗格' : '至少保留一个窗格'}
          className={`w-6 h-6 rounded flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#F87171] ${
            canClose
              ? 'text-[#7D8590] hover:text-[#F87171] hover:bg-[#261A1E] cursor-pointer'
              : 'text-[#484F58] cursor-not-allowed'
          }`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
