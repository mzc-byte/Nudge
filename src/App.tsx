import { useCallback, useEffect, useMemo, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { SplitLayoutRenderer } from './components/SplitLayoutRenderer';
import { ptyBridge, isTauriRuntime, supportsRawTerminal, tauriPtyBridge } from './services/bridge';
import type {
  DragPayload,
  DropZone,
  LayoutNode,
  PtySession,
} from './types/terminal';
import {
  closePane,
  createInitialLayout,
  dropSessionOnPane,
  findPaneById,
  findPaneBySessionId,
  getAllPanes,
  movePane,
  rebindOrphanedPanes,
  splitPane,
  updatePaneSession,
} from './utils/layoutTree';

export default function App() {
  const [sessions, setSessions] = useState<PtySession[]>(() => ptyBridge.listSessions());
  const [layout, setLayout] = useState<LayoutNode>(() =>
    createInitialLayout(ptyBridge.listSessions().map((s) => s.id)),
  );
  const [focusedPaneId, setFocusedPaneId] = useState<string>('pane-1');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [activeDrag, setActiveDrag] = useState<DragPayload | null>(null);
  const [bootState, setBootState] = useState<'loading' | 'ready' | 'error'>(
    isTauriRuntime ? 'loading' : 'ready',
  );
  const [bootError, setBootError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Tauri 桌面端初始化：先挂接全局事件并 hydrate，后端无会话时自动创建 1 个默认会话
  const initializeApp = useCallback(async () => {
    if (!isTauriRuntime) return;
    setBootState('loading');
    setBootError(null);
    try {
      let list = await tauriPtyBridge.hydrate();
      if (list.length === 0) {
        const created = await tauriPtyBridge.createSession();
        const latest = ptyBridge.listSessions();
        list = latest.some((s) => s.id === created.id) ? latest : [...list, created];
      }
      setSessions(list);
      setLayout(createInitialLayout(list.map((s) => s.id)));
      setFocusedPaneId('pane-1');
      setBootState('ready');
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err));
      setBootState('error');
    }
  }, []);

  useEffect(() => {
    if (isTauriRuntime) {
      void initializeApp();
    }
  }, [initializeApp]);

  // Subscribe to session list updates (including /rename triggered inside any terminal)
  useEffect(() => {
    return ptyBridge.onSessionsChange((nextSessions) => {
      setSessions(nextSessions);
    });
  }, []);

  // Keyboard shortcut: Ctrl+B / Cmd+B toggles sidebar collapse
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setSidebarCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const sessionsById = useMemo(() => {
    const map = new Map<string, PtySession>();
    for (const s of sessions) {
      map.set(s.id, s);
    }
    return map;
  }, [sessions]);

  const allPanes = useMemo(() => getAllPanes(layout), [layout]);

  const boundSessionIds = useMemo(() => {
    const set = new Set<string>();
    for (const pane of allPanes) {
      if (pane.sessionId) {
        set.add(pane.sessionId);
      }
    }
    return set;
  }, [allPanes]);

  const paneCountBySession = useMemo(() => {
    const map = new Map<string, number>();
    for (const pane of allPanes) {
      if (pane.sessionId) {
        map.set(pane.sessionId, (map.get(pane.sessionId) ?? 0) + 1);
      }
    }
    return map;
  }, [allPanes]);

  const activePane = useMemo(
    () => findPaneById(layout, focusedPaneId) ?? allPanes[0] ?? null,
    [layout, focusedPaneId, allPanes],
  );

  const activeSessionId = activePane?.sessionId ?? null;

  const handleCreateSession = useCallback(
    async (cwd?: string) => {
      try {
        const created = await ptyBridge.createSession(undefined, cwd);
        const targetPaneId = activePane?.id ?? allPanes[0]?.id;
        if (targetPaneId) {
          setLayout((prev) => updatePaneSession(prev, targetPaneId, created.id));
          setFocusedPaneId(targetPaneId);
        }
        setActionError(null);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [activePane, allPanes],
  );

  const handleSelectSidebarSession = useCallback(
    (sessionId: string) => {
      const existingPane = findPaneBySessionId(layout, sessionId);
      if (existingPane) {
        setFocusedPaneId(existingPane.id);
        return;
      }
      const targetPaneId = activePane?.id ?? allPanes[0]?.id;
      if (targetPaneId) {
        setLayout((prev) => updatePaneSession(prev, targetPaneId, sessionId));
        setFocusedPaneId(targetPaneId);
      }
    },
    [layout, activePane, allPanes],
  );

  const handleCloseSession = useCallback(
    async (sessionId: string) => {
      const remaining = sessions.filter((s) => s.id !== sessionId);
      const fallbackId = remaining[0]?.id ?? null;
      await ptyBridge.closeSession(sessionId);
      setLayout((prev) => rebindOrphanedPanes(prev, sessionId, fallbackId));
    },
    [sessions],
  );

  const handleRenameSession = useCallback(async (sessionId: string, newName: string) => {
    await ptyBridge.renameSession(sessionId, newName);
  }, []);

  const handleSelectPaneSession = useCallback(
    (paneId: string, sessionId: string) => {
      // 同一会话不能同时出现在两个窗格：已在其它窗格显示则直接聚焦该窗格
      const existingPane = findPaneBySessionId(layout, sessionId);
      if (existingPane && existingPane.id !== paneId) {
        setFocusedPaneId(existingPane.id);
        return;
      }
      setLayout((prev) => updatePaneSession(prev, paneId, sessionId));
      setFocusedPaneId(paneId);
    },
    [layout],
  );

  const handleCreateAndBindSession = useCallback(async (paneId: string) => {
    try {
      const created = await ptyBridge.createSession();
      setLayout((prev) => updatePaneSession(prev, paneId, created.id));
      setFocusedPaneId(paneId);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleNewPowerShellPane = useCallback(
    async (paneId: string) => {
      try {
        const created = await ptyBridge.createSession();
        const currentPane = findPaneById(layout, paneId);
        if (!currentPane) return;
        if (!currentPane.sessionId) {
          setLayout((prev) => updatePaneSession(prev, paneId, created.id));
          setFocusedPaneId(paneId);
        } else {
          // 在目标窗格右侧新增一个 PowerShell 窗格（与 Orca 的“+”新建终端一致）
          const { tree, newPaneId } = splitPane(layout, paneId, 'horizontal', created.id);
          setLayout(tree);
          if (newPaneId) {
            setFocusedPaneId(newPaneId);
          }
        }
        setActionError(null);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [layout],
  );

  const handleClosePane = useCallback(
    async (paneId: string) => {
      const pane = findPaneById(layout, paneId);
      const boundSessionId = pane?.sessionId ?? null;
      const nextTree = closePane(layout, paneId);
      setLayout(nextTree);
      if (focusedPaneId === paneId) {
        const nextPanes = getAllPanes(nextTree);
        if (nextPanes[0]) {
          setFocusedPaneId(nextPanes[0].id);
        }
      }
      // 关闭窗格时同时结束它绑定的会话（从左侧在线会话列表中移除并杀掉 PTY）
      if (boundSessionId) {
        const stillUsed = getAllPanes(nextTree).some((p) => p.sessionId === boundSessionId);
        if (!stillUsed) {
          try {
            await ptyBridge.closeSession(boundSessionId);
          } catch (err) {
            setActionError(err instanceof Error ? err.message : String(err));
          }
        }
      }
    },
    [layout, focusedPaneId],
  );

  const handleDropOnPane = useCallback(
    (targetPaneId: string, zone: DropZone, fallbackPayload?: DragPayload | null) => {
      const payload = activeDrag ?? fallbackPayload ?? null;
      setActiveDrag(null);
      if (!payload) return;

      if (payload.kind === 'pane') {
        if (payload.paneId === targetPaneId) return;
        setLayout((prev) => movePane(prev, payload.paneId, targetPaneId, zone));
        setFocusedPaneId(zone === 'center' ? targetPaneId : payload.paneId);
      } else {
        // 已在某个窗格显示的会话不允许再拖入新窗格，直接聚焦已有窗格
        const existingPane = findPaneBySessionId(layout, payload.sessionId);
        if (existingPane) {
          setFocusedPaneId(existingPane.id);
          return;
        }
        setLayout((prev) => {
          const { tree, focusPaneId } = dropSessionOnPane(
            prev,
            payload.sessionId,
            targetPaneId,
            zone,
          );
          setFocusedPaneId(focusPaneId);
          return tree;
        });
      }
    },
    [activeDrag, layout],
  );

  const handleDragEnd = useCallback(() => {
    setActiveDrag(null);
  }, []);

  if (isTauriRuntime && bootState !== 'ready') {
    return (
      <div className="h-screen w-screen bg-[#1E1E1E] text-[#D4D4D4] flex flex-col items-center justify-center gap-4 p-6">
        {bootState === 'loading' ? (
          <p className="text-sm text-[#A0A0A0]">正在连接本地 Nudge 后端…</p>
        ) : (
          <>
            <p className="text-sm text-[#F14C4C] max-w-lg text-center break-words">
              初始化失败：{bootError ?? '未知错误'}
            </p>
            <button
              type="button"
              onClick={() => void initializeApp()}
              className="h-8 px-4 rounded-md bg-[#333333] hover:bg-[#3E3E3E] border border-[#3C3C3C] hover:border-[#3794FF]/50 text-xs font-medium text-[#D4D4D4] transition-colors cursor-pointer"
            >
              重试
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#1E1E1E] text-[#D4D4D4] flex">
      <Sidebar
        sessions={sessions}
        activeSessionId={activeSessionId}
        boundSessionIds={boundSessionIds}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        onCreateSession={handleCreateSession}
        onSelectSession={handleSelectSidebarSession}
        onCloseSession={handleCloseSession}
        onRenameSession={handleRenameSession}
        onDragStart={setActiveDrag}
        onDragEnd={handleDragEnd}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden bg-[#1E1E1E]">
        <SplitLayoutRenderer
          node={layout}
          sessionsById={sessionsById}
          sessions={sessions}
          bridge={ptyBridge}
          rawTerminal={supportsRawTerminal}
          paneCountBySession={paneCountBySession}
          focusedPaneId={activePane?.id ?? focusedPaneId}
          totalPanes={allPanes.length}
          activeDrag={activeDrag}
          onFocusPane={setFocusedPaneId}
          onSelectPaneSession={handleSelectPaneSession}
          onRenameSession={handleRenameSession}
          onCreateAndBindSession={handleCreateAndBindSession}
          onNewPowerShellPane={handleNewPowerShellPane}
          onClosePane={handleClosePane}
          onDragStart={setActiveDrag}
          onDragEnd={handleDragEnd}
          onDropOnPane={handleDropOnPane}
        />
      </main>

      {actionError && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-50 max-w-md rounded-md border border-[#F14C4C]/40 bg-[#2D1B1B] px-3 py-2 text-xs text-[#F48771] shadow-lg flex items-start gap-2"
        >
          <span className="break-words">操作失败：{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="关闭错误提示"
            className="shrink-0 text-[#F48771]/80 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
