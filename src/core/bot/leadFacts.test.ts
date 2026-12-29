import { describe, expect, it } from 'vitest';
import { makeBot, makeLead, makePermission, NOW } from '../../testSupport/botRecords';
import { mergeBlockers } from '../../shared/botGate';
import { changedFiles } from './leadFacts';

const renamed = (from: string, to: string) => `## Committed diff\n\ndiff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;

describe('the files of a change', () => {
  it.each([
    ['a test that ends as a file no runner finds', 'src/export.test.ts', 'src/export.old.ts', 'WEAKENS_TESTS'],
    ['a workflow that ends outside of its folder', '.github/workflows/ci.yml', 'docs/ci.yml', 'TOUCHES_CHECKS']
  ] as const)('name both places of a rename, so the gate sees %s', (_what, from, to, reason) => {
    const files = changedFiles(renamed(from, to));
    expect(files.map(({ path, deleted }) => [path, deleted])).toEqual([[from, true], [to, undefined]]);
    expect(mergeBlockers({ now: NOW, repositoryId: 'project-1', bot: makeBot(), lead: makeLead(), permission: makePermission(), change: { id: 'c1', files } })).toContain(reason);
  });
});
