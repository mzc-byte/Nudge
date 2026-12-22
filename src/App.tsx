import { useCallback, useEffect, useMemo, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { SplitLayoutRenderer } from './components/SplitLayoutRenderer';
import { ptyBridge, isTauriRuntime, supportsRawTerminal, tauriPtyBridge } from './services/bridge';
import type {
  DragPayload,
  DropZone,
  LayoutNode,
  PtySession,
  SplitDirection,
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

  const handleSelectPaneSession = useCallback((paneId: string, sessionId: string) => {
    setLayout((prev) => updatePaneSession(prev, paneId, sessionId));
    setFocusedPaneId(paneId);
  }, []);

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

  const handleSplitPane = useCallback(
    async (paneId: string, direction: SplitDirection) => {
      // Reuse an existing unbound session if available, otherwise spawn a fresh session
      const currentPanes = getAllPanes(layout);
      const visibleIds = new Set(
        currentPanes.map((p) => p.sessionId).filter((id): id is string => Boolean(id)),
      );
      const unboundSession = sessions.find((s) => !visibleIds.has(s.id));
      const targetSession = unboundSession ?? (await ptyBridge.createSession());

      const { tree, newPaneId } = splitPane(layout, paneId, direction, targetSession.id);
      setLayout(tree);
      if (newPaneId) {
        setFocusedPaneId(newPaneId);
      }
    },
    [layout, sessions],
  );

  const handleClosePane = useCallback(
    (paneId: string) => {
      const nextTree = closePane(layout, paneId);
      setLayout(nextTree);
      if (focusedPaneId === paneId) {
        const nextPanes = getAllPanes(nextTree);
        if (nextPanes[0]) {
          setFocusedPaneId(nextPanes[0].id);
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
    [activeDrag],
  );

  const handleDragEnd = useCallback(() => {
    setActiveDrag(null);
  }, []);

  if (isTauriRuntime && bootState !== 'ready') {
    return (
      <div className="h-screen w-screen bg-[#0B0D11] text-[#E6EDF3] flex flex-col items-center justify-center gap-4 p-6">
        {bootState === 'loading' ? (
          <p className="text-sm text-[#8B949E]">正在连接本地 Nudge 后端…</p>
        ) : (
          <>
            <p className="text-sm text-[#F87171] max-w-lg text-center break-words">
              初始化失败：{bootError ?? '未知错误'}
            </p>
            <button
              type="button"
              onClick={() => void initializeApp()}
              className="h-8 px-4 rounded-md bg-[#161B23] hover:bg-[#1D2430] border border-[#262E3B] hover:border-[#38BDF8]/50 text-xs font-medium text-[#E6EDF3] transition-colors cursor-pointer"
            >
              重试
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#0B0D11] text-[#E6EDF3] flex">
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

      <main className="flex-1 min-w-0 h-full overflow-hidden bg-[#0B0D11]">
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
          onCreateAndBindSession={handleCreateAndBindSession}
          onSplitPane={handleSplitPane}
          onClosePane={handleClosePane}
          onDragStart={setActiveDrag}
          onDragEnd={handleDragEnd}
          onDropOnPane={handleDropOnPane}
        />
      </main>

      {actionError && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-50 max-w-md rounded-md border border-[#F87171]/40 bg-[#1F1417] px-3 py-2 text-xs text-[#FCA5A5] shadow-lg flex items-start gap-2"
        >
          <span className="break-words">操作失败：{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="关闭错误提示"
            className="shrink-0 text-[#FCA5A5]/80 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
