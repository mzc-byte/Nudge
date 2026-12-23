import { Group, Panel, Separator } from 'react-resizable-panels';
import type { PtyBridge } from '../services/ptyBridge';
import type {
  DragPayload,
  DropZone,
  LayoutNode,
  PtySession,
} from '../types/terminal';
import { TerminalPane } from './TerminalPane';

interface SplitLayoutRendererProps {
  node: LayoutNode;
  sessionsById: Map<string, PtySession>;
  sessions: PtySession[];
  bridge: PtyBridge;
  rawTerminal: boolean;
  paneCountBySession: Map<string, number>;
  focusedPaneId: string;
  totalPanes: number;
  activeDrag: DragPayload | null;
  onFocusPane: (paneId: string) => void;
  onSelectPaneSession: (paneId: string, sessionId: string) => void;
  onRenameSession: (sessionId: string, newName: string) => void;
  onCreateAndBindSession: (paneId: string) => void;
  onNewPowerShellPane: (paneId: string) => void;
  onClosePane: (paneId: string) => void;
  onDragStart: (payload: DragPayload) => void;
  onDragEnd: () => void;
  onDropOnPane: (
    targetPaneId: string,
    zone: DropZone,
    fallbackPayload?: DragPayload | null,
  ) => void;
}

export function SplitLayoutRenderer({
  node,
  sessionsById,
  sessions,
  bridge,
  rawTerminal,
  paneCountBySession,
  focusedPaneId,
  totalPanes,
  activeDrag,
  onFocusPane,
  onSelectPaneSession,
  onRenameSession,
  onCreateAndBindSession,
  onNewPowerShellPane,
  onClosePane,
  onDragStart,
  onDragEnd,
  onDropOnPane,
}: SplitLayoutRendererProps) {
  if (node.type === 'pane') {
    const boundSession = node.sessionId ? sessionsById.get(node.sessionId) ?? null : null;
    return (
      <TerminalPane
        paneId={node.id}
        session={boundSession}
        sessions={sessions}
        bridge={bridge}
        rawTerminal={rawTerminal}
        soleForSession={!boundSession || (paneCountBySession.get(boundSession.id) ?? 0) <= 1}
        isFocused={focusedPaneId === node.id}
        canClose={totalPanes > 1}
        activeDrag={activeDrag}
        onFocus={() => onFocusPane(node.id)}
        onSelectSession={(sessionId) => onSelectPaneSession(node.id, sessionId)}
        onRenameSession={onRenameSession}
        onCreateAndBindSession={() => onCreateAndBindSession(node.id)}
        onNewPowerShellPane={() => onNewPowerShellPane(node.id)}
        onClosePane={() => onClosePane(node.id)}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDropOnPane={onDropOnPane}
      />
    );
  }

  const [firstChild, secondChild] = node.children;

  return (
    <Group
      id={node.id}
      orientation={node.direction}
      className="h-full w-full min-w-0 min-h-0"
    >
      <Panel
        key={firstChild.id}
        id={firstChild.id}
        defaultSize="50%"
        minSize="15%"
        className="min-w-0 min-h-0 overflow-hidden"
      >
        <SplitLayoutRenderer
          node={firstChild}
          sessionsById={sessionsById}
          sessions={sessions}
          bridge={bridge}
          rawTerminal={rawTerminal}
          paneCountBySession={paneCountBySession}
          focusedPaneId={focusedPaneId}
          totalPanes={totalPanes}
          activeDrag={activeDrag}
          onFocusPane={onFocusPane}
          onSelectPaneSession={onSelectPaneSession}
          onRenameSession={onRenameSession}
          onCreateAndBindSession={onCreateAndBindSession}
          onNewPowerShellPane={onNewPowerShellPane}
          onClosePane={onClosePane}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDropOnPane={onDropOnPane}
        />
      </Panel>

      <Separator
        id={`sep-${node.id}`}
        aria-label={node.direction === 'horizontal' ? '调整左右窗格比例' : '调整上下窗格比例'}
        className="nudge-separator shrink-0"
      />

      <Panel
        key={secondChild.id}
        id={secondChild.id}
        defaultSize="50%"
        minSize="15%"
        className="min-w-0 min-h-0 overflow-hidden"
      >
        <SplitLayoutRenderer
          node={secondChild}
          sessionsById={sessionsById}
          sessions={sessions}
          bridge={bridge}
          rawTerminal={rawTerminal}
          paneCountBySession={paneCountBySession}
          focusedPaneId={focusedPaneId}
          totalPanes={totalPanes}
          activeDrag={activeDrag}
          onFocusPane={onFocusPane}
          onSelectPaneSession={onSelectPaneSession}
          onRenameSession={onRenameSession}
          onCreateAndBindSession={onCreateAndBindSession}
          onNewPowerShellPane={onNewPowerShellPane}
          onClosePane={onClosePane}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDropOnPane={onDropOnPane}
        />
      </Panel>
    </Group>
  );
}
