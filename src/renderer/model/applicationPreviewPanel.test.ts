import { expect, it } from 'vitest';
import type { AttemptSummary } from 'previewhost';
import type { ApplicationPreviewSnapshot } from '../../shared/applicationPreview';
import { previewBlockerCount, previewStatusRow, previewStorageToOpen, runsPreview, type PreviewStatusRowInput } from './applicationPreviewPanel';

const attempt = (state: AttemptSummary['state'], id = 'run'): AttemptSummary => ({
  id, type: 'environment', state, startedAt: '2026-10-09T12:00:00Z', sources: []
});
const base: PreviewStatusRowInput = {
  snapshot: { name: 'app', hasConfigurationFile: true },
  unavailable: false,
  worktree: { state: 'available' },
  dirty: false,
  proposal: false,
  blockers: 0,
  busy: false
};
const row = (overrides: Partial<PreviewStatusRowInput>, snapshot?: Partial<ApplicationPreviewSnapshot>) =>
  previewStatusRow({
    ...base,
    ...overrides,
    snapshot: snapshot ? { name: 'app', hasConfigurationFile: true, ...snapshot } : 'snapshot' in overrides ? overrides.snapshot : base.snapshot
  });

it('gives every state exactly one primary and names it from what exists', () => {
  expect(row({ worktree: { state: 'missing', external: false, pending: false } })).toMatchObject({
    chip: { label: 'Checkout missing' }, primary: { action: 'restore-worktree', label: 'Restore worktree' }, secondary: []
  });
  expect(row({ worktree: { state: 'missing', external: true, pending: false } }).primary?.action).toBe('reconnect-checkout');
  expect(row({ worktree: { state: 'absent', pending: true } })).toMatchObject({ chip: { label: 'Preparing' }, primary: { disabled: true } });
  expect(row({}, { hasConfigurationFile: false })).toMatchObject({
    chip: { label: 'Not configured' }, primary: { action: 'draft' }, secondary: [{ action: 'write', label: 'Write it myself' }]
  });
  expect(row({ agentWorking: true }, { hasConfigurationFile: false }).primary).toMatchObject({ action: 'draft', disabled: true });
  expect(row({ agentDisabledReason: 'No agent' }, { hasConfigurationFile: false })).toMatchObject({
    primary: { action: 'write', label: 'Write preview.yaml' }, secondary: []
  });
  expect(row({}, { hasConfigurationFile: false, status: { name: 'app', busy: false, latest: attempt('stopped') } })).toMatchObject({
    chip: { label: 'Stopped' }, primary: { action: 'start-retained', label: 'Start from last run' }, secondary: [{ action: 'draft' }]
  });
  // A saved Design capture is read-only here: it is never offered as the run to start again.
  expect(row({}, { hasConfigurationFile: false, designAttempts: ['run'], status: { name: 'app', busy: false, latest: attempt('stopped') } }).primary)
    .toMatchObject({ action: 'draft' });
  expect(row({ dirty: true })).toMatchObject({
    chip: { label: 'Unsaved changes' }, primary: { action: 'save-and-review' }, secondary: [{ action: 'revert', label: 'Revert changes' }, { action: 'save' }]
  });
  expect(row({ dirty: true, proposal: true })).toMatchObject({ chip: { label: 'Proposal ready' }, secondary: [{ action: 'discard' }, { action: 'save' }] });
  expect(row({ blockers: 2 })).toMatchObject({
    chip: { label: 'Not running' }, reason: '2 to resolve', primary: { action: 'start', disabled: true, disabledReason: 'Resolve 2 requirements before starting.' }
  });
  expect(row({}, { configurationError: 'Unknown service type' }).primary).toMatchObject({ disabled: true, disabledReason: 'Unknown service type' });
  const approval = { attemptId: 'pending', description: {} as never, secrets: [] };
  expect(row({}, { approval, status: { name: 'app', busy: false, candidate: attempt('starting', 'pending') } })).toMatchObject({
    chip: { label: 'Approval needed' }, primary: { action: 'approve', label: 'Approve and start' }, secondary: [{ action: 'cancel' }]
  });
  expect(row({ blockers: 1 }, { approval, status: { name: 'app', busy: false, candidate: attempt('starting', 'pending') } }).primary?.disabled).toBe(true);
  expect(row({}, { status: { name: 'app', busy: false, candidate: attempt('starting') } })).toMatchObject({ chip: { label: 'Starting' }, secondary: [{ action: 'cancel' }] });
  expect(row({}, { status: { name: 'app', busy: false, url: 'http://127.0.0.1:1', active: attempt('ready') } })).toMatchObject({
    chip: { label: 'Ready' }, url: 'http://127.0.0.1:1', primary: { action: 'open', label: 'Open app' }, secondary: [{ action: 'stop' }]
  });
  // A saved file that is not serving yet stays visible from every tab, not only in Activity.
  expect(row({}, { configurationChanged: true, status: { name: 'app', busy: false, url: 'http://127.0.0.1:1', active: attempt('ready') } })).toMatchObject({
    chip: { label: 'Ready' }, reason: 'Changes not applied', primary: { action: 'open' }
  });
  expect(row({}, { status: { name: 'app', busy: false, url: 'http://127.0.0.1:1', active: attempt('ready') } }).reason).toBeUndefined();
  expect(row({}, { restartReview: { id: 'r', description: {} as never, affected: [] }, status: { name: 'app', busy: false, url: 'http://127.0.0.1:1', active: attempt('ready') } })).toMatchObject({
    chip: { label: 'Restart review' }, primary: { label: 'Approve restart' }
  });
  expect(row({}, { status: { name: 'app', busy: false, latest: attempt('failed') } })).toMatchObject({ chip: { label: 'Startup failed' }, primary: { label: 'Start again' } });
  expect(row({}, { status: { name: 'app', busy: false, url: 'http://127.0.0.1:1', active: attempt('ready', 'old'), latest: attempt('failed') } })).toMatchObject({
    chip: { label: 'Update failed' }, primary: { action: 'open' }
  });
  expect(row({}, { restoredRun: true, status: { name: 'app', busy: false, latest: attempt('stopped') } })).toMatchObject({ chip: { label: 'Stopped' }, primary: { label: 'Start preview' } });
  expect(row({ snapshot: undefined })).toEqual({ secondary: [] });
  expect(row({ unavailable: true })).toMatchObject({ chip: { label: 'Unavailable' } });
  expect(row({ unavailable: true }).primary).toBeUndefined();
});

it('counts one blocker per folder, one for storage, and one per missing value', () => {
  expect(previewBlockerCount({
    storage: { services: ['database'], state: 'locked' },
    secrets: [
      { id: 'a', selected: false, bindings: [], availability: 'locked' },
      { id: 'b', selected: false, bindings: [], availability: 'missing' }
    ],
    connections: ['api'],
    sources: [
      { service: 'api', declaration: '../backend', directory: '/backend', connected: false },
      { service: 'migrate', declaration: '../backend', directory: '/backend', connected: false },
      { service: 'web', declaration: '.', directory: '/web', connected: true }
    ]
  })).toBe(4);
  expect(previewBlockerCount(undefined)).toBe(0);
});

it('says that a new secret storage needs a password where only a secret asks for it, and no database does', () => {
  const secret = (availability: 'new' | 'locked' | 'missing') => ({ id: 'token', selected: false, bindings: [], availability });
  expect(previewStorageToOpen({ secrets: [secret('new')] })).toBe('new');
  expect(previewStorageToOpen({ secrets: [secret('locked')] })).toBe('locked');
  expect(previewStorageToOpen({ secrets: [], storage: { services: ['database'], state: 'new' } })).toBe('new');
  expect(previewStorageToOpen({ secrets: [secret('missing')], storage: { services: ['database'], state: 'unlocked' } })).toBeUndefined();
});

it('counts no blocker for a secret the repository\'s record lends when the run starts', () => {
  const secrets = [
    { id: 'NPM_TOKEN', selected: false, bindings: [{ key: 'NPM_TOKEN' }], availability: 'repository' as const },
    { id: 'token', selected: false, bindings: [{ key: 'TOKEN' }], availability: 'missing' as const }
  ];
  expect(previewBlockerCount({ secrets, connections: [], sources: [] })).toBe(1);
});

// While a runner is away, or not heard from yet, its driver's steps wait in place rather than vanish and
// come back (DESIGN.md "keeps its place and says why").
it('gives the preview\'s steps to the host\'s owner, and to a runner task\'s driver unless the runner lets drivers start none', () => {
  const driver = { owner: false, driving: true };
  expect(runsPreview({ owner: true, driving: false }, 'DRIVER')).toBe(true);
  expect(runsPreview(driver, 'OPERATOR')).toBe(true);
  expect(runsPreview(driver, 'DRIVER')).toBe(true);
  expect(runsPreview(driver, undefined)).toBe(true);
  expect(runsPreview(driver, 'NONE')).toBe(false);
  expect(runsPreview({ owner: false, driving: false }, 'DRIVER')).toBe(false);
});
