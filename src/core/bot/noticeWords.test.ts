import { expect, it } from 'vitest';
import type { AgentUse } from '../../shared/bot';
import { makeLead, minutes } from '../../testSupport/botRecords';
import { tookOver } from './noticeWords';

it('says once who took a task over and why, where the app did that and nobody told the person', () => {
  const codex = makeLead().use;
  const opus: AgentUse = { ...codex, agent: 'claude-agent-acp', model: 'opus-5.6', by: 'BACKUP', why: 'Codex reached its limit', since: minutes(0) };
  const after = (use: Partial<AgentUse>, since?: string) => tookOver({ use: { ...opus, ...use }, before: [codex] }, since);
  expect(after({}, minutes(-1))).toBe('Opus works on it now, not Codex: Codex reached its limit.');
  // Told already, or the person's and the bot's own doing.
  expect(after({}, minutes(1))).toBeUndefined();
  for (const by of ['PERSON', 'WORDS', 'BOT'] as const) expect(after({ by })).toBeUndefined();
  expect(tookOver({ use: opus, before: [] }, undefined)).toBeUndefined();
});
