import { useEffect, useRef, useState } from 'react';
import { FolderOpen, PanelLeftClose, PanelLeftOpen, Plus, X } from 'lucide-react';
import { isTauriRuntime } from '../services/bridge';
import type { DragPayload, PtySession } from '../types/terminal';
import { AgentLogo, SessionStatusIndicator } from './SessionIcons';

interface SidebarProps {
  sessions: PtySession[];
  activeSessionId: string | null;
  boundSessionIds: Set<string>;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onCreateSession: (cwd?: string) => void;
  onSelectSession: (sessionId: string) => void;
  onCloseSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, newName: string) => void;
  onDragStart: (payload: DragPayload) => void;
  onDragEnd: () => void;
}

export function Sidebar({
  sessions,
  activeSessionId,
  boundSessionIds,
  collapsed,
  onToggleCollapse,
  onCreateSession,
  onSelectSession,
  onCloseSession,
  onRenameSession,
  onDragStart,
  onDragEnd,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  const startRename = (session: PtySession) => {
    setEditingId(session.id);
    setDraftName(session.name);
  };

  const commitRename = () => {
    if (!editingId) return;
    const trimmed = draftName.trim();
    if (trimmed) {
      onRenameSession(editingId, trimmed);
    }
    setEditingId(null);
    setDraftName('');
  };

  const cancelRename = () => {
    setEditingId(null);
    setDraftName('');
  };

  const handleChooseFolderAndCreate = async () => {
    if (!isTauriRuntime) return;
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        multiple: false,
        title: '选择会话工作目录',
      });
      if (typeof selected === 'string' && selected) {
        onCreateSession(selected);
      }
    } catch (err) {
      console.error('[nudge] 选择工作目录失败:', err);
    }
  };

  if (collapsed) {
    return (
      <aside
        aria-label="会话侧边栏（已折叠）"
        className="w-10 shrink-0 h-full bg-[#252526] border-r border-[#3C3C3C] flex flex-col items-center py-2 gap-2 select-none"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="展开侧边栏"
          title="展开侧边栏 (Ctrl+B)"
          className="w-7 h-7 rounded flex items-center justify-center text-[#A0A0A0] hover:text-[#E7E7E7] hover:bg-[#2A2D2E] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF]"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => onCreateSession()}
          aria-label="新建会话"
          title="新建会话"
          className="w-7 h-7 rounded flex items-center justify-center text-[#A0A0A0] hover:text-[#3794FF] hover:bg-[#2A2D2E] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF]"
        >
          <Plus className="w-4 h-4" />
        </button>

        <div className="w-4 h-px bg-[#3C3C3C] my-0.5" />

        <div className="flex flex-col items-center gap-1.5 overflow-y-auto nudge-scroll py-1">
          {sessions.map((session) => {
            const isActive = session.id === activeSessionId;
            return (
              <button
                key={session.id}
                type="button"
                onClick={() => onSelectSession(session.id)}
                aria-label={`切换到会话 ${session.name}`}
                title={session.name}
                className={`w-7 h-7 rounded flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF] ${
                  isActive
                    ? 'bg-[#37373D] text-[#E7E7E7]'
                    : 'text-[#A0A0A0] hover:bg-[#2A2D2E] hover:text-[#D4D4D4]'
                }`}
              >
                {session.busy ? (
                  <SessionStatusIndicator busy />
                ) : session.agent ? (
                  <AgentLogo agent={session.agent} className="w-4 h-4" />
                ) : (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#4EC9B0]" />
                )}
              </button>
            );
          })}
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="会话侧边栏"
      className="w-[204px] shrink-0 h-full bg-[#252526] border-r border-[#3C3C3C] flex flex-col select-none"
    >
      {/* Minimal App Brand & Collapse Toggle */}
      <div className="h-9 px-3 border-b border-[#3C3C3C] flex items-center justify-between gap-2 shrink-0">
        <span className="text-[13px] font-semibold tracking-tight text-[#E7E7E7] whitespace-nowrap shrink-0">
          Nudge
        </span>
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="折叠侧边栏"
          title="折叠侧边栏 (Ctrl+B)"
          className="w-6 h-6 rounded flex items-center justify-center text-[#858585] hover:text-[#D4D4D4] hover:bg-[#2A2D2E] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF]"
        >
          <PanelLeftClose className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Primary Action: split button — default dir + choose folder */}
      <div className="p-2.5 pb-2 shrink-0 flex items-stretch gap-1">
        <button
          type="button"
          onClick={() => onCreateSession()}
          title="使用默认目录新建会话"
          className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#333333] hover:bg-[#3E3E3E] active:bg-[#4A4A4A] border border-[#3C3C3C] hover:border-[#3794FF]/50 text-[#D4D4D4] text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF]"
        >
          <Plus className="w-3.5 h-3.5 text-[#3794FF] shrink-0" />
          <span>新建会话</span>
        </button>
        {isTauriRuntime && (
          <button
            type="button"
            onClick={() => void handleChooseFolderAndCreate()}
            aria-label="选择文件夹并新建会话"
            title="选择文件夹并新建会话"
            className="w-8 h-8 shrink-0 rounded-md bg-[#333333] hover:bg-[#3E3E3E] active:bg-[#4A4A4A] border border-[#3C3C3C] hover:border-[#3794FF]/50 text-[#A0A0A0] hover:text-[#3794FF] flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3794FF]"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Online Sessions Section Header */}
      <div className="px-3 pt-1.5 pb-1 flex items-center justify-between text-[11px] text-[#858585]">
        <span>在线会话</span>
        <span className="font-mono tabular-nums text-[#6E6E6E]">{sessions.length}</span>
      </div>

      {/* Sessions List */}
      <div className="flex-1 overflow-y-auto nudge-scroll px-1.5 pb-2" role="list" aria-label="在线会话列表">
        {sessions.length === 0 ? (
          <div className="px-2.5 py-6 text-center text-xs text-[#6E6E6E]">
            暂无在线会话
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {sessions.map((session) => {
              const isFocused = session.id === activeSessionId;
              const isVisibleInPane = boundSessionIds.has(session.id);
              const isEditing = editingId === session.id;

              return (
                <div
                  key={session.id}
                  role="listitem"
                  data-session-id={session.id}
                  draggable={!isEditing && !isVisibleInPane}
                  onDragStart={(e) => {
                    if (isEditing || isVisibleInPane) {
                      e.preventDefault();
                      return;
                    }
                    const payload: DragPayload = { kind: 'session', sessionId: session.id };
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('application/x-nudge-drag', JSON.stringify(payload));
                    e.dataTransfer.setData('text/plain', session.name);
                    onDragStart(payload);
                  }}
                  onDragEnd={onDragEnd}
                  className={`group relative flex items-center gap-2 h-8 px-2 rounded-md transition-colors ${
                    isFocused
                      ? 'bg-[#37373D] text-[#E7E7E7]'
                      : 'text-[#C6C6C6] hover:bg-[#333333] hover:text-[#D4D4D4]'
                  } ${isVisibleInPane ? 'cursor-default' : (!isEditing ? 'cursor-grab active:cursor-grabbing' : '')}`}
                >
                  {/* Status indicator (spinning when busy) + detected Agent logo */}
                  <SessionStatusIndicator busy={session.busy} dimmed={!isVisibleInPane} />
                  {session.agent && (
                    <AgentLogo agent={session.agent} className="w-3.5 h-3.5 -ml-1" />
                  )}

                  {isEditing ? (
                    <input
                      ref={editInputRef}
                      type="text"
                      value={draftName}
                      aria-label={`重命名会话 ${session.name}`}
                      onChange={(e) => setDraftName(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelRename();
                        }
                      }}
                      className="flex-1 min-w-0 h-6 px-1.5 bg-[#1E1E1E] border border-[#3794FF] rounded text-xs font-mono text-[#E7E7E7] outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectSession(session.id)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startRename(session);
                      }}
                      title={`${session.name}（双击重命名）`}
                      className="flex-1 min-w-0 text-left text-xs font-mono truncate py-1 cursor-pointer focus-visible:outline-none focus-visible:text-[#3794FF]"
                    >
                      {session.name}
                    </button>
                  )}

                  {!isEditing && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseSession(session.id);
                      }}
                      aria-label={`关闭会话 ${session.name}`}
                      title={`关闭 ${session.name}`}
                      className="w-5 h-5 rounded shrink-0 flex items-center justify-center text-[#858585] hover:text-[#F14C4C] hover:bg-[#3A1D1D] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#F14C4C]"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
