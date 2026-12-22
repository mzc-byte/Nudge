import { useEffect, useRef, useState } from 'react';
import { FolderOpen, PanelLeftClose, PanelLeftOpen, Plus, X } from 'lucide-react';
import { isTauriRuntime } from '../services/bridge';
import type { DragPayload, PtySession } from '../types/terminal';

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
        className="w-10 shrink-0 h-full bg-[#111419] border-r border-[#1C212B] flex flex-col items-center py-2 gap-2 select-none"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="展开侧边栏"
          title="展开侧边栏 (Ctrl+B)"
          className="w-7 h-7 rounded flex items-center justify-center text-[#8B949E] hover:text-[#F0F6FC] hover:bg-[#1B2029] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => onCreateSession()}
          aria-label="新建会话"
          title="新建会话"
          className="w-7 h-7 rounded flex items-center justify-center text-[#8B949E] hover:text-[#38BDF8] hover:bg-[#1B2029] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
        >
          <Plus className="w-4 h-4" />
        </button>

        <div className="w-4 h-px bg-[#1C212B] my-0.5" />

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
                className={`w-7 h-7 rounded flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8] ${
                  isActive
                    ? 'bg-[#1D2533] text-[#F0F6FC]'
                    : 'text-[#8B949E] hover:bg-[#181D26] hover:text-[#E6EDF3]'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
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
      className="w-[204px] shrink-0 h-full bg-[#111419] border-r border-[#1C212B] flex flex-col select-none"
    >
      {/* Minimal App Brand & Collapse Toggle */}
      <div className="h-9 px-3 border-b border-[#1C212B] flex items-center justify-between gap-2 shrink-0">
        <span className="text-[13px] font-semibold tracking-tight text-[#F0F6FC] whitespace-nowrap shrink-0">
          Nudge
        </span>
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="折叠侧边栏"
          title="折叠侧边栏 (Ctrl+B)"
          className="w-6 h-6 rounded flex items-center justify-center text-[#7D8590] hover:text-[#E6EDF3] hover:bg-[#1B2029] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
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
          className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#161B23] hover:bg-[#1D2430] active:bg-[#222B3A] border border-[#262E3B] hover:border-[#38BDF8]/50 text-[#E6EDF3] text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
        >
          <Plus className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>新建会话</span>
        </button>
        {isTauriRuntime && (
          <button
            type="button"
            onClick={() => void handleChooseFolderAndCreate()}
            aria-label="选择文件夹并新建会话"
            title="选择文件夹并新建会话"
            className="w-8 h-8 shrink-0 rounded-md bg-[#161B23] hover:bg-[#1D2430] active:bg-[#222B3A] border border-[#262E3B] hover:border-[#38BDF8]/50 text-[#8B949E] hover:text-[#38BDF8] flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38BDF8]"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Online Sessions Section Header */}
      <div className="px-3 pt-1.5 pb-1 flex items-center justify-between text-[11px] text-[#7D8590]">
        <span>在线会话</span>
        <span className="font-mono tabular-nums text-[#6E7681]">{sessions.length}</span>
      </div>

      {/* Sessions List */}
      <div className="flex-1 overflow-y-auto nudge-scroll px-1.5 pb-2" role="list" aria-label="在线会话列表">
        {sessions.length === 0 ? (
          <div className="px-2.5 py-6 text-center text-xs text-[#6E7681]">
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
                  draggable={!isEditing}
                  onDragStart={(e) => {
                    if (isEditing) {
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
                      ? 'bg-[#1A212E] text-[#F0F6FC]'
                      : 'text-[#9DA7B3] hover:bg-[#161B23] hover:text-[#E6EDF3]'
                  } ${!isEditing ? 'cursor-grab active:cursor-grabbing' : ''}`}
                >
                  {/* Live active status green dot */}
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isVisibleInPane ? 'bg-[#22C55E]' : 'bg-[#22C55E]/70'
                    }`}
                  />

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
                      className="flex-1 min-w-0 h-6 px-1.5 bg-[#0B0D11] border border-[#38BDF8] rounded text-xs font-mono text-[#F0F6FC] outline-none"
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
                      className="flex-1 min-w-0 text-left text-xs font-mono truncate py-1 cursor-pointer focus-visible:outline-none focus-visible:text-[#38BDF8]"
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
                      className="w-5 h-5 rounded shrink-0 flex items-center justify-center text-[#7D8590] hover:text-[#F87171] hover:bg-[#261A1E] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#F87171]"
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
