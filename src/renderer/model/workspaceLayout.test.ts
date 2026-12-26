import { describe, expect, it } from 'vitest';
import {
  focusedPanelWidth,
  LIST_WIDTH,
  persistDesignLayout,
  persistFocusedPanelWidth,
  persistListView,
  savedDesignLayout,
  savedListView
} from './workspaceLayout';

function memoryStorage(initial?: string) {
  let value = initial ?? null;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    }
  };
}

describe('what a window keeps of its layout', () => {
  it('keeps how each list stands, apart from the other one and from the panels', () => {
    const storage = memoryStorage();
    const chats = { order: 'REPOSITORY', folded: ['Older'], width: 300, closed: true } as const;
    persistFocusedPanelWidth('task-side-panel', 224, storage);
    persistListView('chats', chats, storage);
    persistDesignLayout('canvas', storage);

    expect(savedListView('chats', storage)).toEqual(chats);
    expect(savedListView('designs', storage)).toEqual({ order: 'TIME', folded: [], width: LIST_WIDTH.usual, closed: false });
    expect(focusedPanelWidth('task-side-panel', 176, 176, 240, storage)).toBe(224);
    expect(savedDesignLayout(storage)).toBe('canvas');
  });

  it('starts anew from what it cannot read, and keeps a width between the least and the most', () => {
    expect(savedListView('chats', memoryStorage('{bad')).order).toBe('TIME');
    const stored = (list: unknown) => memoryStorage(JSON.stringify({ version: 1, lists: { chats: list } }));
    expect(savedListView('chats', stored({ order: 'COLOUR', folded: 'all', width: 5_000 }))).toEqual({ order: 'TIME', folded: [], width: LIST_WIDTH.most, closed: false });
    expect(savedListView('chats', stored({ width: 1 })).width).toBe(LIST_WIDTH.least);
  });

  it('clamps a panel at the point of use', () => {
    const storage = memoryStorage();
    persistFocusedPanelWidth('design-conversation', 900, storage);
    expect(focusedPanelWidth('design-conversation', 380, 320, 640, storage)).toBe(640);
    expect(focusedPanelWidth('preview-agent', 268, 220, 360, storage)).toBe(268);
  });
});
