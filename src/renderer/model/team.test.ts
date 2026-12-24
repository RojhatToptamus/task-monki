import { describe, expect, it } from 'vitest';
import type { RunnerPresence } from '../../shared/teamAdmin';
import { makeTaskRecord } from '../../testSupport/rendererRecords';
import { followTeamTask, runnerAwayWords, runnerAwayWork, runnerPresenceWord, runnerStateWords, strandedExit, strandedStatus, teamLifecycle, teamPhaseStatus } from './team';

describe('team task phases', () => {
  it('names phases as the board does', () => {
    expect(teamPhaseStatus('IN_REVIEW')).toEqual({ label: 'Review', tone: 'action' });
    expect(teamPhaseStatus('ARCHIVED')).toEqual({ label: 'Archived', tone: 'neutral' });
    expect(teamPhaseStatus(null)).toEqual({ label: 'Unknown', tone: 'neutral' });
  });
});

describe('a runner that is away', () => {
  const now = new Date('2026-10-29T15:00:00');
  const today = '2026-10-29T14:02:00';
  const earlier = '2026-10-27T09:30:00';
  // As the app says a time elsewhere: the clock today, the day before.
  const clock = (value: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
  const day = (value: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(value));
  const host = (state: RunnerPresence['state'], offline?: RunnerPresence['offline'], lastSeenAt: string | null = null, revokedAt?: string) =>
    ({ name: 'linux-runner', state, ...(offline === undefined ? {} : { offline }), lastSeenAt, ...(revokedAt ? { revokedAt } : {}) });

  it('names where a runner stands in one word: offline without a reason is unreachable, never heard from is offline', () => {
    expect([host('ONLINE', null), host('OFFLINE', 'STOPPED', today), host('OFFLINE', 'UNREACHABLE', today), host('OFFLINE', undefined, today)]
      .map(runnerPresenceWord)).toEqual(['Online', 'Stopped', 'Unreachable', 'Unreachable']);
    expect([host('OFFLINE', 'REVOKED', today, today), host('OFFLINE', 'UNREACHABLE'), host('OFFLINE')].map(runnerPresenceWord))
      .toEqual(['Revoked', 'Offline', 'Offline']);
  });

  it('tells the driver the work of a revoked runner is as last read, promising nothing more', () => {
    for (const work of ['turn', 'queued', 'review'] as const) {
      const words = runnerAwayWork({ ...host('OFFLINE', 'REVOKED', today, today), name: 'build-01' }, work, now)!;
      expect(words.headline).toBe(`build-01 was revoked at ${clock(today)}`);
      expect(words.detail).toBe(`It can no longer connect; the ${work === 'review' ? 'review' : 'turn'} shows as it was last read.`);
      expect(words.detail).not.toMatch(/reconnect|when the runner is back|still/u);
    }
  });

  it('says in Settings where each runner stands in one vocabulary, with the clock today and the date before', () => {
    expect(runnerStateWords(host('ONLINE', null, today), now)).toBe('Online');
    expect(runnerStateWords(host('OFFLINE', 'STOPPED', today), now)).toBe(`Stopped at ${clock(today)}`);
    expect(runnerStateWords(host('OFFLINE', 'STOPPED', earlier), now)).toBe(`Stopped on ${day(earlier)}`);
    expect(runnerStateWords(host('OFFLINE', 'UNREACHABLE', earlier), now)).toBe(`Unreachable since ${day(earlier)}`);
    expect(runnerStateWords(host('OFFLINE', 'REVOKED', today, today), now)).toBe(`Revoked at ${clock(today)}`);
    expect(runnerStateWords(host('OFFLINE', 'REVOKED', today, earlier), now)).toBe(`Revoked on ${day(earlier)}`);
    // Without a time the hub kept, the word stands alone.
    expect([host('OFFLINE', 'STOPPED'), host('OFFLINE', 'REVOKED')].map((runner) => runnerStateWords(runner, now))).toEqual(['Stopped', 'Revoked']);
    // Never heard from: not unreachable, since it was never reached; offline without a reason is unreachable.
    expect(runnerStateWords(host('OFFLINE', 'UNREACHABLE'), now)).toBe('Not connected yet');
    expect(runnerStateWords(host('OFFLINE', undefined, today), now)).toBe(`Unreachable since ${clock(today)}`);
  });

  it('says why a runner\'s steps wait wherever one is held, naming it and its state from the hub', () => {
    const away = (...args: Parameters<typeof host>) => ({ ...host(...args), name: 'build-01' });
    expect(runnerAwayWords(away('ONLINE', null, today), now)).toBeUndefined();
    expect(runnerAwayWords(away('OFFLINE', 'STOPPED', today), now)).toBe('build-01 is stopped');
    expect(runnerAwayWords(away('OFFLINE', 'UNREACHABLE', earlier), now)).toBe(`build-01 is unreachable since ${day(earlier)}`);
    expect(runnerAwayWords(away('OFFLINE', 'REVOKED', today, today), now)).toBe('build-01 was revoked');
    expect(runnerAwayWords(away('OFFLINE', 'UNREACHABLE'), now)).toBe('build-01 has not connected yet');
  });

  it('tells the driver a turn or review is as last seen, never under way, naming the runner and what follows', () => {
    const away = (...args: Parameters<typeof host>) => ({ ...host(...args), name: 'build-01' });
    expect(runnerAwayWork(away('ONLINE', null, today), 'turn', now)).toBeUndefined();
    expect(runnerAwayWork(away('OFFLINE', 'UNREACHABLE', today), 'turn', now)).toEqual({
      headline: `Last seen working at ${clock(today)}`,
      detail: 'build-01 may still be working; changes show when it reconnects. An approval it asks for waits.'
    });
    // Stopped, the turn ended with it: the panel's own steps say what can follow, and when.
    expect(runnerAwayWork(away('OFFLINE', 'STOPPED', today), 'turn', now)).toEqual({
      headline: `build-01 stopped at ${clock(today)}`,
      detail: 'The turn was interrupted.'
    });
    expect(runnerAwayWork(away('OFFLINE', 'UNREACHABLE', earlier), 'review', now)).toEqual({
      headline: `Last seen reviewing on ${day(earlier)}`,
      detail: 'build-01 may still be reviewing; changes show when it reconnects.'
    });
    expect(runnerAwayWork(away('OFFLINE', 'STOPPED'), 'review', now)).toEqual({
      headline: 'build-01 stopped',
      detail: 'The review was interrupted; it can be run again when build-01 is back.'
    });
    // A turn still queued had not started: stopped, it was not interrupted; unreachable, it was not seen working.
    expect(runnerAwayWork(away('OFFLINE', 'STOPPED', today), 'queued', now)).toEqual({
      headline: `build-01 stopped at ${clock(today)}`,
      detail: 'The turn had not started; it can be retried when build-01 is back.'
    });
    expect(runnerAwayWork(away('OFFLINE', 'UNREACHABLE', today), 'queued', now)).toEqual({
      headline: `Last seen queued at ${clock(today)}`,
      detail: 'build-01 may have started it; changes show when it reconnects. An approval it asks for waits.'
    });
  });

  it('takes where the runner stands from the directory alone, and what moved only from a read not older', () => {
    const entry = (leaseVersion: number, receivedSequence: number, state: RunnerPresence['state'], driver: string) =>
      ({ leaseVersion, receivedSequence, driver, host: { name: 'linux-runner', state, lastSeenAt: null } });
    const held = entry(2, 40, 'OFFLINE', 'Sam');
    // The directory says the runner is back, though its read is older than the page's: the runner's word holds, the rest stays.
    expect(followTeamTask(held, entry(1, 30, 'ONLINE', 'Dana'), 'directory')).toEqual(entry(2, 40, 'ONLINE', 'Sam'));
    expect(followTeamTask(held, entry(2, 41, 'ONLINE', 'Dana'), 'directory')).toEqual(entry(2, 41, 'ONLINE', 'Dana'));
    // A read of the task, answered or refused, never moves where the runner stands.
    expect(followTeamTask(held, entry(2, 41, 'ONLINE', 'Dana'), 'read')).toEqual(entry(2, 41, 'OFFLINE', 'Dana'));
    expect(followTeamTask(entry(2, 40, 'ONLINE', 'Sam'), entry(2, 40, 'OFFLINE', 'Sam'), 'read')).toEqual(entry(2, 40, 'ONLINE', 'Sam'));
    expect(followTeamTask(held, held, 'read')).toBe(held);
  });

  it('shows no work in flight on the track of a task whose runner is away', () => {
    const running = makeTaskRecord({ workflowPhase: 'IN_PROGRESS', projection: { agentRun: 'RUNNING' } });
    const current = (online: boolean) => teamLifecycle(running, online).find((step) => step.state === 'current');
    expect(current(true)).toMatchObject({ label: 'In progress', status: { label: 'Running' }, inFlight: true });
    expect(current(false)).toMatchObject({ label: 'In progress', status: { label: 'In progress' }, inFlight: false });
  });
});

describe('a revoked runner\'s task or Design', () => {
  const revoked = { state: 'OFFLINE' as const, offline: 'REVOKED' as const, lastSeenAt: null };
  const driver = { role: 'member', canDrive: true, repositoryRead: true };
  const reader = { role: 'member', canDrive: false, repositoryRead: true };
  const admin = { role: 'admin', canDrive: false, repositoryRead: false };

  it('says it cannot continue until archived, and never while its runner is only away', () => {
    expect(strandedStatus({ host: revoked, workflowPhase: 'IN_PROGRESS' })).toEqual({ label: 'Runner removed', tone: 'error' });
    expect(strandedStatus({ host: revoked, workflowPhase: 'ARCHIVED' })).toBeUndefined();
    expect(strandedStatus({ host: { state: 'OFFLINE', offline: 'STOPPED', lastSeenAt: null }, workflowPhase: 'IN_PROGRESS' })).toBeUndefined();
  });

  it('offers Archive to one who may drive or administers, then Delete to an admin only', () => {
    const open = { host: revoked, workflowPhase: 'IN_PROGRESS' as const };
    const archived = { host: revoked, workflowPhase: 'ARCHIVED' as const };
    expect([driver, reader, admin, undefined].map((membership) => strandedExit(open, membership))).toEqual(['ARCHIVE', undefined, 'ARCHIVE', undefined]);
    expect([driver, reader, admin].map((membership) => strandedExit(archived, membership))).toEqual([undefined, undefined, 'DELETE']);
    expect(strandedExit({ host: { state: 'ONLINE', offline: null, lastSeenAt: null }, workflowPhase: 'IN_PROGRESS' }, admin)).toBeUndefined();
  });
});
