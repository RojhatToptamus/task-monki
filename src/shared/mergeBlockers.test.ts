import { describe, expect, it } from 'vitest';
import { makeBot, makeLead, makePermission, minutes, NOW } from '../testSupport/botRecords';
import { isTestFile, MERGE_BLOCKERS, mergeBlockers, touchesInterface, type ChangedFile, type GateFacts, type MergeBlocker } from './botGate';

const file = (path: string, more: Partial<ChangedFile> = {}): ChangedFile => ({ path, added: ['const total = 1;'], ...more });
const deliver = { through: 'MERGE' as const, change: 'c1', at: NOW };
const look = (change: string, pictures = 4) => ({ path: '/', change, at: NOW, status: 200, pictures: Array.from({ length: pictures }, (_, index) => `picture-${index}`) });
const pull = { head: 'h1', ours: true, open: true, draft: false, hasBase: true, methods: ['SQUASH' as const], askedForChange: false, openThreads: 0 };

/** A reviewed change of code under a permission, whose checks passed. */
const READY: GateFacts = {
  now: NOW, repositoryId: 'project-1', bot: makeBot(), permission: makePermission(), lead: makeLead({ deliver }), change: { id: 'c1', files: [file('src/export.ts')] },
  review: { change: 'c1', status: 'PASSED', open: 0 }, pull, pushed: { head: 'h1', at: minutes(-10) }, checks: { head: 'h1', passed: 3, failed: 0, waiting: 0, canceled: 0 }, busy: false
};
const files = (...changed: ChangedFile[]) => ({ change: { id: 'c1', files: changed } });
const checks = (counts: Partial<NonNullable<GateFacts['checks']>>) => ({ checks: { head: 'h1', passed: 3, failed: 0, waiting: 0, canceled: 0, ...counts } });

/** What brings up each reason, and the step of the app or of a person that takes it away again. */
const REASONS: Record<MergeBlocker, { facts: Array<Partial<GateFacts>>; goesBy: string; then?: Partial<GateFacts> }> = {
  NO_PERMISSION: { facts: [{ permission: undefined }, { permission: makePermission({ endsAt: NOW }) }, { permission: makePermission({ repositoryIds: ['project-2'] }) }], goesBy: 'the person gives one, or merges' },
  NOT_LED: { facts: [{ lead: makeLead({ deliver, state: 'HANDED_BACK' }) }, { lead: makeLead({ deliver, botId: 'bot-2' }) }], goesBy: 'the person hands it to the bot' },
  NOT_OURS: { facts: [{ pull: { ...pull, ours: false } }], goesBy: 'the person merges it' },
  NOT_READY: { facts: [{ pull: { ...pull, draft: true } }, { pull: { ...pull, open: false } }], goesBy: 'the app marks it ready' },
  MOVED: { facts: [{ pull: { ...pull, head: 'h2' }, checks: { head: 'h2', passed: 1, failed: 0, waiting: 0, canceled: 0 } }, { lead: makeLead({ deliver: { ...deliver, change: 'c0' } }) }], goesBy: 'the bot reads the change as it is' },
  NO_CHECKS: { facts: [checks({ passed: 0 })], goesBy: 'a check runs, or the person merges' },
  CHECKS: { facts: [checks({ failed: 1 }), checks({ waiting: 1 }), checks({ canceled: 1 })], goesBy: 'its agent repairs it, or they end' },
  BEHIND: { facts: [{ pull: { ...pull, hasBase: false } }], goesBy: 'the app brings the base into it' },
  REVIEW: { facts: [{ review: undefined }, { review: { change: 'c0', status: 'PASSED', open: 0 } }, { review: { change: 'c1', status: 'NEEDS_CHANGES', open: 1 } }, { review: { change: 'c1', status: 'INCONCLUSIVE', open: 0 } }], goesBy: 'a review passes' },
  NOT_SEEN: {
    facts: [files(file('src/Hero.tsx')), { ...files(file('src/Hero.tsx')), lead: makeLead({ deliver, looks: [look('c1', 2)] }) }, { ...files(file('src/Hero.tsx')), lead: makeLead({ deliver: { ...deliver, unseen: 'the menu' }, looks: [look('c1')] }) }],
    goesBy: 'the bot looks at the page', then: { lead: makeLead({ deliver, looks: [look('c1')] }) }
  },
  PEOPLE: { facts: [{ pull: { ...pull, askedForChange: true } }, { pull: { ...pull, openThreads: 1 } }], goesBy: 'the thread is answered' },
  OPEN_QUESTION: { facts: [{ busy: true }], goesBy: 'somebody answers' },
  TOUCHES_CHECKS: { facts: [files(file('.github/workflows/ci.yml')), files(file('package.json', { scriptsChanged: true })), files(file('docs/CODEOWNERS')), files(file('Jenkinsfile'))], goesBy: 'the person merges it' },
  WEAKENS_TESTS: { facts: [files(file('src/export.test.ts', { deleted: true })), files(file('src/export.test.ts', { added: ['it.skip(\'adds\', () => {'] })), files(file('src/lib.rs', { added: ['#[ignore]'] }))], goesBy: 'the person merges it' },
  REFUSED: { facts: [{ pull: { ...pull, methods: [] } }], goesBy: 'the platform offers a way again' }
};

describe('the gate', () => {
  it('is open for a change to which nothing speaks against', () => {
    expect(mergeBlockers(READY)).toEqual([]);
  });

  it.each(MERGE_BLOCKERS)('says %s where its fact is there, and opens again when somebody settled it', (reason) => {
    const { facts, goesBy, then } = REASONS[reason];
    for (const fact of facts) expect(mergeBlockers({ ...READY, ...fact }), JSON.stringify(fact)).toEqual([reason]);
    expect(mergeBlockers({ ...READY, ...then }), goesBy).toEqual([]);
  });

  it('is never open while a fact is missing', () => {
    const whole = Object.keys(READY).filter((key) => !['now', 'repositoryId'].includes(key)) as Array<keyof GateFacts>;
    for (const key of whole) expect(mergeBlockers({ ...READY, [key]: undefined }), key).not.toEqual([]);
    for (const key of ['hasBase', 'methods', 'askedForChange', 'openThreads'] as const) expect(mergeBlockers({ ...READY, pull: { ...pull, [key]: undefined } }), key).toHaveLength(1);
    // Checks of another commit say nothing of this one.
    expect(mergeBlockers({ ...READY, checks: { head: 'h0', passed: 3, failed: 0, waiting: 0, canceled: 0 } })).toEqual(['NO_CHECKS', 'CHECKS']);
    expect(mergeBlockers({ now: NOW, repositoryId: 'project-1' })).toEqual([...MERGE_BLOCKERS]);
  });

  /** Whole cases, because two reasons that are right alone can hold each other up. */
  const none = checks({ passed: 0 });
  const documents = { ...files(file('README.md'), file('docs/guide.rst'), file('LICENSE.txt')), review: undefined };
  const page = files(file('src/Hero.tsx'));
  it.each<[string, Partial<GateFacts>, MergeBlocker[]]>([
    ['documents whose checks passed, without a review', documents, []],
    ['documents for which no check started within five minutes', { ...documents, ...none }, []],
    ['documents just pushed', { ...documents, ...none, pushed: { head: 'h1', at: minutes(-4) } }, ['NO_CHECKS']],
    ['documents with a failed check', { ...documents, ...checks({ failed: 1 }) }, ['CHECKS']],
    ['requirements.txt, which names the packages to install', { ...files(file('requirements.txt')), review: undefined }, ['REVIEW']],
    ['AGENTS.md, which steers agents', { ...files(file('AGENTS.md')), review: undefined }, ['REVIEW']],
    ['a document and a file of code', { ...files(file('README.md'), file('src/export.ts')), review: undefined }, ['REVIEW']],
    ['code of a bot that reviews nothing, which the app would merge by itself', { bot: makeBot({ reviews: false }), review: undefined }, ['REVIEW']],
    ['a page that was seen as it is', { ...page, lead: makeLead({ deliver, looks: [look('c1')] }) }, []],
    ['a page that was seen before the last change', { ...page, lead: makeLead({ deliver, looks: [look('c0')] }) }, ['NOT_SEEN']],
    ['a page of a project without a preview', page, ['NOT_SEEN']]
  ])('%s', (_what, facts, reasons) => {
    expect(mergeBlockers({ ...READY, ...facts })).toEqual(reasons);
  });

  it('knows a test and a page by their path', () => {
    expect(['src/a.test.ts', 'tests/a.py', 'pkg/a_test.go', 'test_a.py', 'a/__tests__/b.js', 'src/latest.ts', 'src/contest/a.ts'].map(isTestFile)).toEqual([true, true, true, true, true, false, false]);
    expect(['src/Hero.tsx', 'a.css', 'logo.svg', 'src/Hero.test.tsx', 'tests/shot.png', 'src/a.ts'].map((path) => touchesInterface([file(path)]))).toEqual([true, true, true, false, false, false]);
  });
});
