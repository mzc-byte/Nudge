import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closePane,
  computeDropZone,
  createInitialLayout,
  dropSessionOnPane,
  findPaneById,
  findPaneBySessionId,
  getAllPanes,
  movePane,
  rebindOrphanedPanes,
  resetLayoutIdCounter,
  splitPane,
  swapPaneSessions,
  updatePaneSession,
} from './layoutTree';

test('createInitialLayout creates a 2-pane horizontal split when 2+ sessions exist', () => {
  const layout = createInitialLayout(['pty-1', 'pty-2']);
  assert.equal(layout.type, 'split');
  if (layout.type === 'split') {
    assert.equal(layout.direction, 'horizontal');
    assert.equal(layout.children[0].type, 'pane');
    assert.equal(layout.children[1].type, 'pane');
  }
  const panes = getAllPanes(layout);
  assert.equal(panes.length, 2);
  assert.equal(panes[0].sessionId, 'pty-1');
  assert.equal(panes[1].sessionId, 'pty-2');
});

test('splitPane supports arbitrary nested horizontal and vertical splits', () => {
  resetLayoutIdCounter(10);
  const initial = createInitialLayout(['pty-1', 'pty-2']);
  const firstSplit = splitPane(initial, 'pane-2', 'vertical', 'pty-3');
  assert.ok(firstSplit.newPaneId);

  const panesAfterVertical = getAllPanes(firstSplit.tree);
  assert.equal(panesAfterVertical.length, 3);
  assert.deepEqual(
    panesAfterVertical.map((p) => p.sessionId),
    ['pty-1', 'pty-2', 'pty-3'],
  );

  const secondSplit = splitPane(firstSplit.tree, firstSplit.newPaneId!, 'horizontal', 'pty-4');
  assert.ok(secondSplit.newPaneId);
  const panesAfterNested = getAllPanes(secondSplit.tree);
  assert.equal(panesAfterNested.length, 4);
  assert.equal(findPaneBySessionId(secondSplit.tree, 'pty-4')?.id, secondSplit.newPaneId);
});

test('closePane collapses parent split and refuses to close last pane', () => {
  resetLayoutIdCounter(20);
  const initial = createInitialLayout(['pty-1', 'pty-2']);
  const afterCloseRight = closePane(initial, 'pane-2');
  assert.equal(afterCloseRight.type, 'pane');
  if (afterCloseRight.type === 'pane') {
    assert.equal(afterCloseRight.id, 'pane-1');
    assert.equal(afterCloseRight.sessionId, 'pty-1');
  }

  // Attempting to close the sole remaining pane leaves it intact
  const stillOne = closePane(afterCloseRight, 'pane-1');
  assert.deepEqual(stillOne, afterCloseRight);
});

test('updatePaneSession and rebindOrphanedPanes update session bindings cleanly', () => {
  const initial = createInitialLayout(['pty-1', 'pty-2']);
  const switched = updatePaneSession(initial, 'pane-2', 'pty-1');
  assert.equal(findPaneById(switched, 'pane-2')?.sessionId, 'pty-1');

  const rebound = rebindOrphanedPanes(switched, 'pty-1', 'pty-3');
  const panes = getAllPanes(rebound);
  assert.deepEqual(
    panes.map((p) => p.sessionId),
    ['pty-3', 'pty-3'],
  );
});

test('splitPane never collides with initial pane-1 or pane-2 IDs even when counter starts at 1', () => {
  resetLayoutIdCounter(1);
  const initial = createInitialLayout(['pty-1', 'pty-2']);
  const res = splitPane(initial, 'pane-2', 'vertical', 'pty-3');
  const panes = getAllPanes(res.tree);
  const ids = panes.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, `Duplicate pane IDs detected: ${ids.join(', ')}`);
});

test('computeDropZone detects center and all four edges accurately', () => {
  const rect = { left: 100, top: 100, width: 400, height: 400 };
  assert.equal(computeDropZone(rect, 300, 300), 'center');
  assert.equal(computeDropZone(rect, 120, 300), 'left');
  assert.equal(computeDropZone(rect, 480, 300), 'right');
  assert.equal(computeDropZone(rect, 300, 120), 'top');
  assert.equal(computeDropZone(rect, 300, 480), 'bottom');
});

test('movePane swaps panes on center drop and re-splits vertically on bottom drop', () => {
  resetLayoutIdCounter(30);
  const initial = createInitialLayout(['pty-1', 'pty-2']);

  // Swap via center drop
  const swapped = movePane(initial, 'pane-1', 'pane-2', 'center');
  assert.deepEqual(
    getAllPanes(swapped).map((p) => p.sessionId),
    ['pty-2', 'pty-1'],
  );

  // Move pane-1 to bottom edge of pane-2 -> converts horizontal split into vertical split [pane-2, pane-1]
  const stacked = movePane(initial, 'pane-1', 'pane-2', 'bottom');
  assert.equal(stacked.type, 'split');
  if (stacked.type === 'split') {
    assert.equal(stacked.direction, 'vertical');
    assert.equal(stacked.children[0].id, 'pane-2');
    assert.equal(stacked.children[1].id, 'pane-1');
  }
});

test('dropSessionOnPane rebinds on center and splits with new pane on edge', () => {
  resetLayoutIdCounter(40);
  const initial = createInitialLayout(['pty-1', 'pty-2']);

  const rebound = dropSessionOnPane(initial, 'pty-3', 'pane-1', 'center');
  assert.equal(findPaneById(rebound.tree, 'pane-1')?.sessionId, 'pty-3');
  assert.equal(getAllPanes(rebound.tree).length, 2);

  const edgeSplit = dropSessionOnPane(initial, 'pty-3', 'pane-2', 'top');
  const panes = getAllPanes(edgeSplit.tree);
  assert.equal(panes.length, 3);
  assert.equal(panes[1].sessionId, 'pty-3');
  assert.equal(panes[2].sessionId, 'pty-2');
});

test('swapPaneSessions directly exchanges two pane sessions', () => {
  const initial = createInitialLayout(['pty-1', 'pty-2']);
  const swapped = swapPaneSessions(initial, 'pane-1', 'pane-2');
  assert.equal(findPaneById(swapped, 'pane-1')?.sessionId, 'pty-2');
  assert.equal(findPaneById(swapped, 'pane-2')?.sessionId, 'pty-1');
});
