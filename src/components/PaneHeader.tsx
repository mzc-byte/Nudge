import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import type { DragPayload, PtySession } from '../types/terminal';
import { AgentLogo, SessionStatusIndicator } from './SessionIcons';

interface PaneHeaderProps {
  paneId: string;
  currentSession: PtySession | null;
  sessions: PtySession[];
  isFocused: boolean;
  canClose: boolean;
  onSelectSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, newName: string) => void;
  onCreateAndBindSession: () => void;
  onNewPowerShellPane: () => void;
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
  onRenameSession,
  onCreateAndBindSession,
  onNewPowerShellPane,
  onClosePane,
  onDragStart,
  onDragEnd,
}: PaneHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingName && nameInputRef.current) {
      nameInputRef.current.focus();
      nameInputRef.current.select();
    }
  }, [editingName]);

  const startRename = () => {
    if (!currentSession) return;
    setMenuOpen(false);
    setDraftName(currentSession.name);
    setEditingName(true);
  };

  const commitRename = () => {
    const trimmed = draftName.trim();
    if (currentSession && trimmed && trimmed !== currentSession.name) {
      onRenameSession(currentSession.id, trimmed);
    }
    setEditingName(false);
    setDraftName('');
  };

  const cancelRename = () => {
    setEditingName(false);
    setDraftName('');
  };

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

  const handleDragStart = (event: React.DragEvent<HTMLElement>) => {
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
      title="拖动标题栏到其他窗格的左/右/上/下边缘可重新排列"
      className={`h-9 px-2 border-b flex items-center justify-between gap-2 shrink-0 select-none transition-colors relative cursor-grab active:cursor-grabbing ${
        isFocused
          ? 'bg-[#2D2D2D] border-[#3C3C3C]'
          : 'bg-[#252526] border-[#3C3C3C]'
      }`}
    >
      {isFocused && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-[#3794FF]/80"
        />
      )}
      {/* Session Selector Dropdown (whole tab is draggable, double-click to rename) */}
      <div ref={menuContainerRef} className="relative min-w-0 flex items-center gap-0.5">
        {editingName && currentSession ? (
          <input
            ref={nameInputRef}
            type="text"
            value={draftName}
            draggable={false}
            aria-label={`重命名会话 ${currentSession.name}`}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                commitRename();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelRename();
              }
            }}
            className="h-6 w-[150px] px-1.5 rounded bg-[#3C3C3C] border border-[#3794FF] text-xs font-mono text-[#E7E7E7] outline-none"
          />
        ) : (
          <button
            type="button"
            draggable={!menuOpen}
            onDragStart={(e) => {
              e.stopPropagation();
              handleDragStart(e);
            }}
            onDragEnd={(e) => {
              e.stopPropagation();
              onDragEnd();
            }}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((prev) => !prev);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              startRename();
            }}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            aria-label={`切换窗格会话，当前 ${sessionLabel}`}
            title={`${sessionLabel}（双击重命名，拖动可重新排列）`}
            className={`h-6 max-w-[200px] px-1.5 rounded flex items-center gap-1.5 text-xs font-mono transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF] ${
              isFocused
                ? 'text-[#E7E7E7] hover:bg-[#3A3D41]'
                : 'text-[#C6C6C6] hover:bg-[#2A2D2E] hover:text-[#D4D4D4]'
            }`}
          >
            {currentSession ? (
              <SessionStatusIndicator busy={currentSession.busy} />
            ) : (
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6E6E6E]"
              />
            )}
            {currentSession?.agent && (
              <AgentLogo agent={currentSession.agent} className="w-3.5 h-3.5 -ml-0.5" />
            )}
            <span className="truncate">{sessionLabel}</span>
            <ChevronDown className="w-3 h-3 text-[#858585] shrink-0" />
          </button>
        )}

        {menuOpen && (
          <div
            role="listbox"
            aria-label="选择终端会话"
            className="absolute left-0 top-full mt-1 w-48 py-1 rounded-md bg-[#333333] border border-[#454545] shadow-xl shadow-black/50 z-40"
          >
            {sessions.length === 0 ? (
              <div className="px-2.5 py-1.5 text-xs text-[#858585]">暂无在线会话</div>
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
                        ? 'bg-[#37373D] text-[#E7E7E7]'
                        : 'text-[#CCCCCC] hover:bg-[#2A2D2E] hover:text-[#E7E7E7]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <SessionStatusIndicator busy={s.busy} />
                      {s.agent && <AgentLogo agent={s.agent} className="w-3.5 h-3.5" />}
                      <span className="truncate">{s.name}</span>
                    </span>
                    {selected && <Check className="w-3 h-3 text-[#3794FF] shrink-0" />}
                  </button>
                );
              })
            )}

            <div className="my-1 border-t border-[#3C3C3C]" />

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateAndBindSession();
                setMenuOpen(false);
              }}
              className="w-full px-2.5 py-1.5 text-left text-xs text-[#3794FF] hover:bg-[#2A2D2E] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span>新建并切换会话</span>
            </button>
          </div>
        )}
      </div>

      {/* New PowerShell Pane (+) & Close Controls */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onNewPowerShellPane();
          }}
          aria-label="新建 PowerShell 窗格"
          title="新建 PowerShell（向右分屏）"
          className="w-6 h-6 rounded flex items-center justify-center text-[#858585] hover:text-[#3794FF] hover:bg-[#3A3D41] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF]"
        >
          <Plus className="w-3.5 h-3.5" />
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
          className={`w-6 h-6 rounded flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#F14C4C] ${
            canClose
              ? 'text-[#858585] hover:text-[#F14C4C] hover:bg-[#3A1D1D] cursor-pointer'
              : 'text-[#5A5A5A] cursor-not-allowed'
          }`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
