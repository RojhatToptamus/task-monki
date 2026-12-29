import { describe, expect, it } from 'vitest';
import { CHECK_LOG_LIMITS, boundCheckLog, holdsUnshippedWork, rulesHoldMerge, withLastChoice } from './pullRequestActions';

it('offers the way to merge that the person chose last in the project, while the repository allows it', () => {
  const options = { methods: ['MERGE' as const, 'SQUASH' as const], defaultMethod: 'MERGE' as const, deletesBranchOnMerge: false, canDeleteBranch: false };
  expect(withLastChoice(options, ['MERGE', 'SQUASH'])).toEqual({ ...options, defaultMethod: 'SQUASH', chosen: 'SQUASH' });
  for (const chosen of [[], ['SQUASH', 'REBASE'], [undefined]]) expect(withLastChoice(options, chosen)).toEqual(options);
});

it('tells a merge that the rules of the platform hold from one that a base, a check or a comment holds, on both platforms', () => {
  const held = [{ mergeStateStatus: 'BLOCKED', mergeable: 'MERGEABLE' }, { detailed_merge_status: 'not_approved' }, { detailed_merge_status: 'locked_paths' }];
  const free = [
    { mergeStateStatus: 'CLEAN' }, { mergeStateStatus: 'BEHIND' }, { mergeStateStatus: 'BLOCKED', mergeable: 'CONFLICTING' }, { detailed_merge_status: 'mergeable' }, { detailed_merge_status: 'need_rebase' },
    { detailed_merge_status: 'conflict' }, { detailed_merge_status: 'ci_still_running' }, { detailed_merge_status: 'discussions_not_resolved' }, { detailed_merge_status: 'a_reason_of_tomorrow' }, undefined
  ];
  expect([held.map(rulesHoldMerge), free.filter(rulesHoldMerge)]).toEqual([[true, true, true], []]);
});

describe('boundCheckLog', () => {
  it('keeps what a terminal shows at the end: a redrawn line at its last draw, and the latest lines past the bound', () => {
    const progress = 'Downloading 10%\rDownloading 55%\rDownloading 100%';
    expect(boundCheckLog(`${progress}\r\n`)).toEqual({ text: 'Downloading 100%', truncated: false });

    const lines = Array.from({ length: CHECK_LOG_LIMITS.lines + 20 }, (_, index) => `step ${index + 1}`);
    // A stack under a plain error is kept: only the platform's own error mark ends a log early.
    const bounded = boundCheckLog([progress, ...lines, 'Error: expected 2, got 3', '    at save (save.js:2:9)', '', ''].join('\n'));
    expect(bounded.truncated).toBe(true);
    expect(bounded.text.split('\n')).toHaveLength(CHECK_LOG_LIMITS.lines);
    expect(bounded.text.split('\n').slice(-2)).toEqual(['Error: expected 2, got 3', '    at save (save.js:2:9)']);

    // A log that marks its error ends there: the cleanup after a failed step is not what failed.
    const actions = boundCheckLog([
      '2026-10-17T14:53:54.9347399Z ##[group]Run node --test',
      '2026-10-17T14:53:54.9599951Z ##[endgroup]',
      'not ok 1 - shouts the greeting',
      '##[error]Process completed with exit code 1.',
      'Post job cleanup.',
      '[command]/usr/bin/git version'
    ].join('\n'));
    // Only earlier lines left out count as truncated: the cleanup after the error is not what the note is about.
    expect(actions).toEqual({ text: 'Run node --test\nnot ok 1 - shouts the greeting\nError: Process completed with exit code 1.', truncated: false });

    // One enormous line is cut to the bound from its end, never left over it.
    const long = boundCheckLog(`${'x'.repeat(CHECK_LOG_LIMITS.chars * 2)}\nlast`);
    expect(long).toEqual({ text: 'last', truncated: true });

    // A credential is redacted before that cut, which would otherwise leave its tail unrecognized.
    const secret = 'SECRET-TOKEN-VALUE';
    const split = boundCheckLog(`${'a'.repeat(5_000)}${secret}${'b'.repeat(CHECK_LOG_LIMITS.chars - 10)}`,
      (text) => text.replaceAll(secret, '[REDACTED]'));
    expect(split.text).toBe(`[REDACTED]${'b'.repeat(CHECK_LOG_LIMITS.chars - 10)}`);

    // A log of megabytes keeps its end, and says earlier lines were left out.
    const huge = boundCheckLog(`${'noise\n'.repeat(400_000)}##[error]The end failed.\nPost job cleanup.`);
    expect(huge.text.split('\n').slice(-1)).toEqual(['Error: The end failed.']);
    expect(huge.truncated).toBe(true);
    // A log read only to its end begins inside a line, which goes, and earlier lines were left out.
    expect(boundCheckLog('ise line\nRun npm test\n##[error]It failed.', undefined, true)).toEqual({ text: 'Run npm test\nError: It failed.', truncated: true });
  });

  // A job can print any number of GitLab section markers and leave them open.
  it('reads a log of section markers left open in linear time, and still drops whole markers', () => {
    expect(boundCheckLog('section_start:1700000000:build[collapsed=true]\rBuilding\nsection_end:1700000001:build\rdone').text).toBe('Building\ndone');
    const started = performance.now();
    boundCheckLog('section_start:1:a['.repeat(60_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('holdsUnshippedWork', () => {
  it('keeps a worktree with work the pull request lacks from merging, and lets a URL push of the pull request head through', () => {
    const head = 'a'.repeat(40);
    expect(holdsUnshippedWork({ status: 'DIRTY', headSha: head }, head)).toBe(true);
    expect(holdsUnshippedWork({ status: 'DIVERGED', headSha: head }, head)).toBe(true);
    expect(holdsUnshippedWork({ status: 'COMMITTED_UNPUSHED', headSha: 'b'.repeat(40) }, head)).toBe(true);
    // Imported work is pushed by URL and has no upstream, so Git calls it unpushed: its head is the pull request's.
    expect(holdsUnshippedWork({ status: 'COMMITTED_UNPUSHED', headSha: head }, head)).toBe(false);
    expect(holdsUnshippedWork({ status: 'COMMITTED_UNPUSHED', headSha: head }, undefined)).toBe(true);
    expect(holdsUnshippedWork({ status: 'PUSHED', headSha: head }, head)).toBe(false);
  });
});
