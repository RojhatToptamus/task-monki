import { describe, expect, it } from 'vitest';
import { SleepBlocker } from './sleepBlocker';

describe('SleepBlocker', () => {
  // Electron counts each start by itself: a second one that nobody stops keeps the computer awake until the app quits.
  it('has one hold at most, and none once it lets go', () => {
    const held = new Set<number>();
    let next = 0;
    const blocker = new SleepBlocker({
      start: (type) => {
        expect(type).toBe('prevent-app-suspension');
        held.add(next);
        return next++;
      },
      stop: (id) => held.delete(id)
    });
    blocker.set(false);
    blocker.set(true);
    blocker.set(true);
    expect(held.size).toBe(1);
    blocker.set(false);
    blocker.set(false);
    expect(held.size).toBe(0);
    blocker.set(true);
    expect(held.size).toBe(1);
  });
});
