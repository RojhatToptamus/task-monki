import { describe, expect, it } from 'vitest';
import { TASK_STORE_SCHEMA_VERSION, type DesignDetailSnapshot } from '../../shared/contracts';
import { designForRights, designFrameLink, listedDesigns, runnerDesignRights, type DirectoryEntry } from './runnerDesigns';

const entry = (overrides: Partial<DirectoryEntry> = {}): DirectoryEntry => ({
  taskId: 'design-r', kind: 'DESIGN', organizationId: 'org_acme', title: 'Quiet portfolio', workflowPhase: 'READY', attention: null,
  driver: { personId: 'usr_dana', displayName: 'Dana Reyes' }, host: { hostId: 'host_1', name: 'linux-runner', state: 'ONLINE', offline: null, lastSeenAt: null }, ...overrides
});
const member = (membership: { canDrive: boolean; repositoryRead: boolean }, organizationId = 'org_acme') => ({
  user: { id: 'usr_sam' }, memberships: [{ organizationId, ...membership }]
});

describe('a runner\'s Designs', () => {
  it('lists This computer\'s Designs, then the directory\'s Designs only, each once, with the runner it lives on', () => {
    const local = { id: 'design-l', title: 'Poster', runtimeId: 'codex', status: 'READY' as const, updatedAt: '2026-11-01T09:00:00.000Z' };
    const listed = listedDesigns({
      localHostId: 'local',
      local: [local],
      directory: [entry(), entry({ taskId: 'task-1', kind: 'TASK', title: 'A task' }), entry({ taskId: 'design-l' }),
        entry({ taskId: 'design-a', workflowPhase: 'ARCHIVED' }), entry({ taskId: 'design-q', attention: 'NEEDS_INPUT' })]
    });
    expect(listed.map((design) => [design.id, design.hostId, design.runnerName, design.status])).toEqual([
      ['design-l', 'local', undefined, 'READY'],
      ['design-r', 'host_1', 'linux-runner', 'READY'],
      ['design-a', 'host_1', 'linux-runner', 'ARCHIVED'],
      ['design-q', 'host_1', 'linux-runner', 'NEEDS_INPUT']
    ]);
  });

  it('gives reading to repository read, driving to the driver who may drive, and the wheel to another who may; anything unknown is no', () => {
    expect(runnerDesignRights(entry(), member({ canDrive: true, repositoryRead: true }))).toMatchObject({ reads: true, drives: false, mayTakeWheel: true, driverName: 'Dana Reyes' });
    expect(runnerDesignRights(entry({ driver: { personId: 'usr_sam', displayName: 'Sam' } }), member({ canDrive: true, repositoryRead: true })))
      .toMatchObject({ reads: true, drives: true, mayTakeWheel: false });
    // Holding the wheel without the right to drive drives nothing.
    expect(runnerDesignRights(entry({ driver: { personId: 'usr_sam', displayName: 'Sam' } }), member({ canDrive: false, repositoryRead: true })))
      .toMatchObject({ reads: true, drives: false, mayTakeWheel: false });
    expect(runnerDesignRights(entry(), member({ canDrive: true, repositoryRead: false }))).toMatchObject({ reads: false, drives: false, mayTakeWheel: false });
    expect(runnerDesignRights(entry(), member({ canDrive: true, repositoryRead: true }, 'org_other'))).toMatchObject({ reads: false, drives: false });
    expect(runnerDesignRights(entry(), undefined)).toMatchObject({ reads: false, drives: false, mayTakeWheel: false });
  });

  it('withholds every driver\'s step from a reader, saying who drives', () => {
    const project = {
      schemaVersion: TASK_STORE_SCHEMA_VERSION,
      actions: { canRefine: true, queuedTurnCount: 0, canStop: true, canRestart: true, canRestore: true, canDuplicate: true, canArchive: true, canDelete: true }
    } as DesignDetailSnapshot;
    const read = designForRights(project, { reads: true, drives: false, mayTakeWheel: true, driverName: 'Dana Reyes' });
    expect(read.actions).toEqual({
      canRefine: false, refineDisabledReason: 'Dana Reyes drives this Design.', queuedTurnCount: 0,
      canStop: false, canRestart: false, canRestore: false, canDuplicate: false, canArchive: false, canDelete: false
    });
    expect(designForRights(project, { reads: true, drives: true, mayTakeWheel: false })).toBe(project);
  });

  it('takes a framed Design\'s link request only as https without credentials, within bounds', () => {
    const ask = (url: unknown, type = 'task-monki-design-link') => designFrameLink({ type, url });
    expect(ask('https://example.com/pricing?plan=team')).toEqual({ url: 'https://example.com/pricing?plan=team', host: 'example.com' });
    for (const refused of [
      ask('http://example.com/'), ask('https://user:secret@example.com/'), ask('javascript:alert(1)'), ask('file:///etc/passwd'),
      ask(`https://example.com/${'a'.repeat(2_048)}`), ask(42), ask('https://example.com/', 'other'), designFrameLink('https://example.com/'), designFrameLink(null)
    ]) expect(refused).toBeUndefined();
  });
});
