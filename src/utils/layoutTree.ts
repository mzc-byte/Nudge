import type { LayoutNode, PaneNode, SplitDirection } from '../types/terminal';

let idCounter = 2;

function collectAllNodeIds(node: LayoutNode, into: Set<string>): void {
  into.add(node.id);
  if (node.type === 'split') {
    collectAllNodeIds(node.children[0], into);
    collectAllNodeIds(node.children[1], into);
  }
}

function nextUniqueNodeId(prefix: 'pane' | 'split', usedIds: Set<string>): string {
  let candidate = '';
  do {
    idCounter += 1;
    candidate = `${prefix}-${idCounter}`;
  } while (usedIds.has(candidate));
  usedIds.add(candidate);
  return candidate;
}

/**
 * Reset deterministic node ID counter (useful in unit tests).
 */
export function resetLayoutIdCounter(start = 2): void {
  idCounter = start;
}

/**
 * Create the initial two-pane horizontal split layout binding Session-1 & Session-2,
 * or a single pane when fewer than two sessions exist.
 */
export function createInitialLayout(sessionIds: string[]): LayoutNode {
  if (sessionIds.length >= 2) {
    return {
      type: 'split',
      id: 'split-root',
      direction: 'horizontal',
      children: [
        { type: 'pane', id: 'pane-1', sessionId: sessionIds[0] },
        { type: 'pane', id: 'pane-2', sessionId: sessionIds[1] },
      ],
    };
  }

  return {
    type: 'pane',
    id: 'pane-1',
    sessionId: sessionIds[0] ?? null,
  };
}

/**
 * Collect all leaf panes in left-to-right / top-to-bottom traversal order.
 */
export function getAllPanes(root: LayoutNode): PaneNode[] {
  if (root.type === 'pane') {
    return [root];
  }
  return [...getAllPanes(root.children[0]), ...getAllPanes(root.children[1])];
}

export function findPaneById(root: LayoutNode, paneId: string): PaneNode | null {
  if (root.type === 'pane') {
    return root.id === paneId ? root : null;
  }
  return findPaneById(root.children[0], paneId) ?? findPaneById(root.children[1], paneId);
}

export function findPaneBySessionId(root: LayoutNode, sessionId: string): PaneNode | null {
  if (root.type === 'pane') {
    return root.sessionId === sessionId ? root : null;
  }
  return (
    findPaneBySessionId(root.children[0], sessionId) ??
    findPaneBySessionId(root.children[1], sessionId)
  );
}

/**
 * Split a target leaf pane along `direction` ('horizontal' = left/right, 'vertical' = top/bottom).
 * Returns the updated tree and the newly created pane ID.
 */
export function splitPane(
  root: LayoutNode,
  targetPaneId: string,
  direction: SplitDirection,
  newSessionId: string | null,
): { tree: LayoutNode; newPaneId: string | null } {
  let createdPaneId: string | null = null;
  const usedIds = new Set<string>();
  collectAllNodeIds(root, usedIds);

  function visit(node: LayoutNode): LayoutNode {
    if (node.type === 'pane') {
      if (node.id !== targetPaneId) {
        return node;
      }
      const newPane: PaneNode = {
        type: 'pane',
        id: nextUniqueNodeId('pane', usedIds),
        sessionId: newSessionId,
      };
      createdPaneId = newPane.id;
      return {
        type: 'split',
        id: nextUniqueNodeId('split', usedIds),
        direction,
        children: [node, newPane],
      };
    }

    const left = visit(node.children[0]);
    const right = visit(node.children[1]);
    if (left === node.children[0] && right === node.children[1]) {
      return node;
    }
    return {
      ...node,
      children: [left, right],
    };
  }

  return { tree: visit(root), newPaneId: createdPaneId };
}

/**
 * Close a leaf pane, collapsing its parent split so the remaining sibling takes full space.
 * Refuses to close the last remaining pane in the workspace.
 */
export function closePane(root: LayoutNode, targetPaneId: string): LayoutNode {
  if (root.type === 'pane') {
    return root;
  }

  function remove(node: LayoutNode): LayoutNode | null {
    if (node.type === 'pane') {
      return node.id === targetPaneId ? null : node;
    }

    const [first, second] = node.children;
    const nextFirst = remove(first);
    const nextSecond = remove(second);

    if (nextFirst === null && nextSecond === null) {
      return null;
    }
    if (nextFirst === null) {
      return nextSecond;
    }
    if (nextSecond === null) {
      return nextFirst;
    }
    if (nextFirst === first && nextSecond === second) {
      return node;
    }
    return {
      ...node,
      children: [nextFirst, nextSecond],
    };
  }

  return remove(root) ?? root;
}

/**
 * Rebind a specific pane to a different session ID.
 */
export function updatePaneSession(
  root: LayoutNode,
  targetPaneId: string,
  sessionId: string | null,
): LayoutNode {
  if (root.type === 'pane') {
    if (root.id !== targetPaneId) {
      return root;
    }
    if (root.sessionId === sessionId) {
      return root;
    }
    return { ...root, sessionId };
  }

  const left = updatePaneSession(root.children[0], targetPaneId, sessionId);
  const right = updatePaneSession(root.children[1], targetPaneId, sessionId);
  if (left === root.children[0] && right === root.children[1]) {
    return root;
  }
  return {
    ...root,
    children: [left, right],
  };
}

/**
 * When a session is closed, rebind any panes referencing it to `fallbackSessionId` (or null).
 */
export function rebindOrphanedPanes(
  root: LayoutNode,
  closedSessionId: string,
  fallbackSessionId: string | null,
): LayoutNode {
  if (root.type === 'pane') {
    if (root.sessionId !== closedSessionId) {
      return root;
    }
    return { ...root, sessionId: fallbackSessionId };
  }

  const left = rebindOrphanedPanes(root.children[0], closedSessionId, fallbackSessionId);
  const right = rebindOrphanedPanes(root.children[1], closedSessionId, fallbackSessionId);
  if (left === root.children[0] && right === root.children[1]) {
    return root;
  }
  return {
    ...root,
    children: [left, right],
  };
}

/**
 * Determine which drop zone (center vs left/right/top/bottom edge) a pointer position falls into.
 */
export function computeDropZone(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): 'center' | 'left' | 'right' | 'top' | 'bottom' {
  if (rect.width <= 0 || rect.height <= 0) {
    return 'center';
  }
  const rx = (clientX - rect.left) / rect.width;
  const ry = (clientY - rect.top) / rect.height;

  const edgeThreshold = 0.28;
  const distLeft = rx;
  const distRight = 1 - rx;
  const distTop = ry;
  const distBottom = 1 - ry;
  const minDist = Math.min(distLeft, distRight, distTop, distBottom);

  if (minDist > edgeThreshold) {
    return 'center';
  }
  if (minDist === distLeft) return 'left';
  if (minDist === distRight) return 'right';
  if (minDist === distTop) return 'top';
  return 'bottom';
}

/**
 * Swap the bound sessions between two panes while preserving the split layout structure.
 */
export function swapPaneSessions(
  root: LayoutNode,
  sourcePaneId: string,
  targetPaneId: string,
): LayoutNode {
  if (sourcePaneId === targetPaneId) return root;
  const source = findPaneById(root, sourcePaneId);
  const target = findPaneById(root, targetPaneId);
  if (!source || !target) return root;

  function visit(node: LayoutNode): LayoutNode {
    if (node.type === 'pane') {
      if (node.id === sourcePaneId) {
        return { ...node, sessionId: target!.sessionId };
      }
      if (node.id === targetPaneId) {
        return { ...node, sessionId: source!.sessionId };
      }
      return node;
    }
    const left = visit(node.children[0]);
    const right = visit(node.children[1]);
    if (left === node.children[0] && right === node.children[1]) {
      return node;
    }
    return { ...node, children: [left, right] };
  }

  return visit(root);
}

/**
 * Insert a pane node next to `targetPaneId` according to an edge drop zone.
 */
function insertPaneAtEdge(
  root: LayoutNode,
  targetPaneId: string,
  insertedPane: PaneNode,
  zone: 'left' | 'right' | 'top' | 'bottom',
): LayoutNode {
  const usedIds = new Set<string>();
  collectAllNodeIds(root, usedIds);
  usedIds.add(insertedPane.id);

  const direction: SplitDirection =
    zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
  const insertBefore = zone === 'left' || zone === 'top';

  function visit(node: LayoutNode): LayoutNode {
    if (node.type === 'pane') {
      if (node.id !== targetPaneId) {
        return node;
      }
      return {
        type: 'split',
        id: nextUniqueNodeId('split', usedIds),
        direction,
        children: insertBefore ? [insertedPane, node] : [node, insertedPane],
      };
    }

    const left = visit(node.children[0]);
    const right = visit(node.children[1]);
    if (left === node.children[0] && right === node.children[1]) {
      return node;
    }
    return { ...node, children: [left, right] };
  }

  return visit(root);
}

/**
 * Move an existing pane onto another pane:
 * - 'center': swaps the two panes' sessions
 * - edge ('left' | 'right' | 'top' | 'bottom'): removes source pane from its old spot and splits target pane on that side
 */
export function movePane(
  root: LayoutNode,
  sourcePaneId: string,
  targetPaneId: string,
  zone: 'center' | 'left' | 'right' | 'top' | 'bottom',
): LayoutNode {
  if (sourcePaneId === targetPaneId) return root;
  const sourcePane = findPaneById(root, sourcePaneId);
  const targetPane = findPaneById(root, targetPaneId);
  if (!sourcePane || !targetPane) return root;

  if (zone === 'center') {
    return swapPaneSessions(root, sourcePaneId, targetPaneId);
  }

  const withoutSource = closePane(root, sourcePaneId);
  // Ensure sourcePane is no longer present before reinserting
  if (findPaneById(withoutSource, sourcePaneId)) {
    return root;
  }

  return insertPaneAtEdge(withoutSource, targetPaneId, sourcePane, zone);
}

/**
 * Drop a sidebar session onto a target pane:
 * - 'center': rebinds target pane to `sessionId`
 * - edge: splits target pane on that edge with a new pane bound to `sessionId`
 */
export function dropSessionOnPane(
  root: LayoutNode,
  sessionId: string,
  targetPaneId: string,
  zone: 'center' | 'left' | 'right' | 'top' | 'bottom',
): { tree: LayoutNode; focusPaneId: string } {
  if (zone === 'center') {
    return {
      tree: updatePaneSession(root, targetPaneId, sessionId),
      focusPaneId: targetPaneId,
    };
  }

  const usedIds = new Set<string>();
  collectAllNodeIds(root, usedIds);
  const newPane: PaneNode = {
    type: 'pane',
    id: nextUniqueNodeId('pane', usedIds),
    sessionId,
  };

  return {
    tree: insertPaneAtEdge(root, targetPaneId, newPane, zone),
    focusPaneId: newPane.id,
  };
}
