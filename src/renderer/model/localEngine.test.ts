import { describe, expect, it } from 'vitest';
import type { SoftwareUpdateState } from '../../shared/softwareUpdate';
import { engineStopped, engineUpdateStep, localNewTaskWait, type EngineStopped } from './localEngine';

const stopped = (reason: Exclude<EngineStopped['reason'], 'SERVER'>): EngineStopped => ({ state: 'stopped', reason, message: 'm', details: '' });

describe('engineStopped', () => {
  it('offers a restart only where a restart can help, and the step that does where it cannot', () => {
    expect(Object.fromEntries((['STARTUP', 'CRASHED', 'PROFILE_LOCKED', 'PROFILE_OLDER_VERSION', 'PROFILE_OTHER_VERSION', 'PROFILE_CORRUPT'] as const)
      .map((reason) => [reason, engineStopped(stopped(reason)).step]))).toEqual({
      STARTUP: 'restart', CRASHED: 'restart', PROFILE_LOCKED: 'restart', PROFILE_OLDER_VERSION: 'fresh', PROFILE_OTHER_VERSION: 'update', PROFILE_CORRUPT: 'reveal'
    });
  });
});

describe('engineUpdateStep', () => {
  const update = (status: SoftwareUpdateState['status'], availableVersion: string | null = null): SoftwareUpdateState =>
    ({ status, currentVersion: '1.0.0', availableVersion, lastCheckedAt: null, progress: null, errorMessage: null });

  it('takes another version\'s data through the update as the rail says it, and says when a check found nothing', () => {
    expect(engineUpdateStep(update('idle'))).toEqual({ label: 'Check for updates', run: 'check' });
    expect(engineUpdateStep(update('checking'))).toEqual({ label: 'Checking…' });
    expect(engineUpdateStep(update('up-to-date'))).toMatchObject({ run: 'check', fact: 'This is the newest Task Monki.' });
    expect(engineUpdateStep(update('available', '1.2.0'))).toEqual({ label: 'Update to 1.2.0', run: 'download' });
    expect(engineUpdateStep(update('downloaded', '1.2.0'))).toEqual({ label: 'Restart to update', run: 'install' });
    // A build without its own updates offers none.
    expect(engineUpdateStep(update('unavailable'))).toBeUndefined();
  });
});

describe('localNewTaskWait', () => {
  it('says what this computer\'s New task waits for: the engine first, then setup', () => {
    expect(localNewTaskWait({ engine: { state: 'starting' }, setup: 'loading' })).toBe('This computer is starting');
    expect(localNewTaskWait({ engine: stopped('PROFILE_LOCKED'), setup: 'complete' }))
      .toBe('Another Task Monki is using this computer\'s data');
    expect(localNewTaskWait({ setup: 'needsRepository' })).toBe('Setup is not finished');
    expect(localNewTaskWait({ setup: 'complete' })).toBeUndefined();
  });
});
