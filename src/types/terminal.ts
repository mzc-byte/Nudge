export type SplitDirection = 'horizontal' | 'vertical';

export interface PtySession {
  id: string;
  name: string;
  cwd: string;
  status: 'active' | 'closed';
  createdAt: number;
}

export type TerminalLineKind =
  | 'banner'
  | 'command'
  | 'stdout'
  | 'nudge-in'
  | 'nudge-out'
  | 'system'
  | 'error';

export interface TerminalLine {
  id: string;
  kind: TerminalLineKind;
  text: string;
  prompt?: string;
  sender?: string;
  timestamp: number;
}

export interface PtyOutputChunk {
  sessionId: string;
  type: 'line' | 'clear';
  line?: TerminalLine;
}

export interface PaneNode {
  type: 'pane';
  id: string;
  sessionId: string | null;
}

export interface SplitNode {
  type: 'split';
  id: string;
  direction: SplitDirection;
  children: [LayoutNode, LayoutNode];
}

export type LayoutNode = PaneNode | SplitNode;

export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';

export type DragPayload =
  | { kind: 'pane'; paneId: string; sessionId: string | null }
  | { kind: 'session'; sessionId: string };

