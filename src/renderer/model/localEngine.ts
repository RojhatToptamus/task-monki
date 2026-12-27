import type { HostStatus } from '../../shared/host/desktopHost';
import type { SoftwareUpdateState } from '../../shared/softwareUpdate';
import type { RepositorySetupState } from './repositories';

/** This computer's engine while it is not ready: its parts wait or stop, the rest of the app stays. */
export type EngineNotReady = Exclude<HostStatus, { state: 'ready' }>;
export type EngineStopped = Extract<HostStatus, { state: 'stopped' }>;
export type EngineWaiting = Extract<HostStatus, { state: 'starting' | 'restarting' }>;

/**
 * What a wait says (DESIGN.md 6.6): one still line where this computer's content goes, the head's
 * line on a page that holds the team's tasks beside its own, and New task's reason. The words name
 * this computer, never its engine.
 */
export function engineWait(status: EngineWaiting): { line: string; mixed: string; reason: string } {
  return status.state === 'starting'
    ? { line: 'Starting…', mixed: 'This computer is starting…', reason: 'This computer is starting' }
    : { line: 'Restarting…', mixed: 'This computer is restarting…', reason: 'This computer is restarting' };
}

/** The one step that helps: a restart, unless what stops it is the data a restart reads again. */
export type EngineStep = 'restart' | 'fresh' | 'update' | 'reveal';

const STOPPED: Record<Exclude<EngineStopped['reason'], 'SERVER'>, { title: string; fact?: string; step: EngineStep }> = {
  STARTUP: { title: 'Task Monki could not start on this computer', step: 'restart' },
  CRASHED: { title: 'Task Monki keeps stopping on this computer', step: 'restart' },
  PROFILE_LOCKED: { title: 'Another Task Monki is using this computer\'s data', fact: 'It is open in another window or process.', step: 'restart' },
  PROFILE_OLDER_VERSION: {
    title: 'An older version of Task Monki saved this computer\'s data', fact: 'This version cannot read it. It stays in a folder of its own when you start fresh.', step: 'fresh'
  },
  // Only the version that saved it reads it; nothing in this one can repair data it cannot read (PERSISTENCE_ARCHITECTURE.md).
  PROFILE_OTHER_VERSION: { title: 'Another version of Task Monki saved this computer\'s data', step: 'update' },
  PROFILE_CORRUPT: { title: 'Task Monki could not read this computer\'s data', step: 'reveal' }
};

/** A stopped state: one title in its words, at most one fact, and its step. Quitting is the system's. */
export function engineStopped(status: EngineStopped): { title: string; fact?: string; step: EngineStep } {
  return status.reason === 'SERVER' ? { title: status.message, step: 'restart' } : STOPPED[status.reason];
}

/**
 * What the engine said as it stopped, once: its message is often its output's last line. Stopping
 * again and again is said by the title; behind Details stays only the output (DESIGN.md 6.6).
 */
export function engineDetails(status: EngineStopped): string {
  if (status.reason === 'CRASHED' || status.reason === 'SERVER') return status.details;
  return status.details.includes(status.message) ? status.details : [status.message, status.details].filter(Boolean).join('\n\n');
}

/**
 * The update step another version's data asks for, in the words the rail's update notice and Settings ›
 * Updates use, and what a check found when it found nothing to install. None where the app has no
 * updates of its own (a development build).
 */
export function engineUpdateStep(state: SoftwareUpdateState): { label: string; run?: 'check' | 'download' | 'install'; fact?: string } | undefined {
  const version = state.availableVersion;
  switch (state.status) {
    case 'unavailable':
      return undefined;
    case 'checking':
      return { label: 'Checking…' };
    case 'downloading':
      return { label: `Downloading ${version ?? 'the update'}` };
    case 'downloaded':
      return { label: 'Restart to update', run: 'install' };
    case 'available':
      return { label: `Update to ${version ?? 'the newest version'}`, run: 'download' };
    case 'error':
      return version
        ? { label: `Update to ${version}`, run: 'download', fact: state.errorMessage ?? 'The download failed.' }
        : { label: 'Check for updates', run: 'check', fact: state.errorMessage ?? 'Could not check for updates.' };
    case 'up-to-date':
      return { label: 'Check for updates', run: 'check', fact: 'This is the newest Task Monki.' };
    default:
      return { label: 'Check for updates', run: 'check' };
  }
}

/**
 * Why This computer's part of New task waits, said on New task while nothing else can take a task
 * (DESIGN.md 6.1): New task decides its locations as it opens, so it waits for this computer.
 */
export function localNewTaskWait(input: { engine?: EngineNotReady; setup: RepositorySetupState }): string | undefined {
  const { engine } = input;
  if (engine) return engine.state === 'stopped' ? engineStopped(engine).title : engineWait(engine).reason;
  return input.setup !== 'complete' ? 'Setup is not finished' : undefined;
}
