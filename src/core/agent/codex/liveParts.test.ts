import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexLiveParts, type CodexLiveText } from './liveParts';

describe('the parts of a Codex turn on their way to the screen', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const said = (delta: string, itemId = 'item-1') => ({ method: 'item/agentMessage/delta' as const, params: { threadId: 'thread-1', turnId: 'turn-1', itemId, delta } });
  const wrote = (delta: string) => ({ method: 'item/commandExecution/outputDelta' as const, params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'command-1', delta } });

  it('shows the first words at once and the next ones together, and what waits before the item ends', () => {
    const shown: string[][] = [];
    const parts = new CodexLiveParts((texts) => { shown.push(texts.map((item) => item.text)); }, () => []);
    parts.add(said('The '));
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([['The ']]);
    for (let word = 0; word < 500; word += 1) parts.add(said('word '));
    vi.advanceTimersByTime(60);
    expect(shown).toEqual([['The '], ['word '.repeat(500)]]);
    parts.add(said('end.'));
    parts.flush();
    expect(shown.at(-1)).toEqual(['end.']);
    parts.add(said('Never shown.'));
    parts.close();
    vi.advanceTimersByTime(1_000);
    expect(shown).toHaveLength(3);
  });

  it('keeps only the newest output of a command that writes faster than it can be shown', () => {
    const shown: CodexLiveText[] = [];
    const parts = new CodexLiveParts((texts) => { shown.push(...texts); }, () => []);
    parts.add(wrote('begins\n'));
    vi.advanceTimersByTime(1);
    for (let line = 0; line < 100_000; line += 1) parts.add(wrote(`line ${line}\n`));
    parts.flush();
    expect(shown[1]!.text.length).toBeLessThanOrEqual(16 * 1024);
    // From a whole line on, up to the newest.
    const text = shown[1]!.redaction.add(shown[1]!.text);
    expect(text).toMatch(/^line \d+\nline /u);
    expect(text.endsWith('line 99999\n')).toBe(true);
  });
});
