import { describe, expect, it } from 'vitest';
import { defaultRunner, runnerTaskBlock, taskCreateInput, teamRunners, type RunnerPlace, type RunnerSource } from './runnerTask';

const runner = (hostId: string, state: RunnerSource['state'], organizationId = 'org_acme'): RunnerSource => ({ hostId, organizationId, name: hostId, state });
/** A place in a chosen repository on `chosen`, among its team's `runners`. */
const at = (chosen: RunnerSource | undefined, runners: readonly RunnerSource[] = chosen ? [chosen] : []): RunnerPlace =>
  ({ repositoryChosen: true, runners, ...(chosen ? { runner: chosen } : {}) });

describe('a new task on a runner', () => {
  it('runs in a team\'s repository on one of that team\'s runners, opening on one that can take the task now', () => {
    const runners = [runner('asleep', 'OFFLINE'), runner('awake', 'ONLINE'), runner('elsewhere', 'ONLINE', 'org_other')];
    expect(teamRunners(runners, 'org_acme').map((candidate) => candidate.hostId)).toEqual(['asleep', 'awake']);
    expect(defaultRunner(teamRunners(runners, 'org_acme'))).toBe('awake');
    expect(defaultRunner([runner('asleep', 'OFFLINE')])).toBe('asleep');
    expect(defaultRunner([])).toBeUndefined();
  });

  it('says why it cannot be created before the hub would refuse it: no repository, no runner or one away, and text the hub does not take', () => {
    const online = at(runner('linux-runner', 'ONLINE'));
    expect(runnerTaskBlock(online, 'Round the tax', 'Round it down.')).toBeUndefined();
    expect(runnerTaskBlock(at(runner('linux-runner', 'OFFLINE')), 'Round the tax', 'Round it down.')).toBe('linux-runner is offline');
    // Away, in the runner's one vocabulary: cut off it is unreachable; its service stopped, stopped.
    const unreachable = at({ ...runner('linux-runner', 'OFFLINE'), lastSeenAt: '2026-11-01T14:31:00.000Z' });
    const stopped = at({ ...runner('linux-runner', 'OFFLINE'), offline: 'STOPPED' as const });
    expect([runnerTaskBlock(unreachable, 'Round the tax', 'Round it down.'), runnerTaskBlock(stopped, 'Round the tax', 'Round it down.')])
      .toEqual(['linux-runner is unreachable', 'linux-runner is stopped']);
    expect(runnerTaskBlock({ repositoryChosen: false, runners: [] }, 'Round the tax', 'Round it down.')).toBe('Choose a repository');
    // A team with no runner yet, and one whose chosen runner is no longer listed.
    expect(runnerTaskBlock(at(undefined), 'Round the tax', 'Round it down.')).toBe('No runner');
    expect(runnerTaskBlock(at(undefined, [runner('linux-runner', 'ONLINE')]), 'Round the tax', 'Round it down.')).toBe('Choose a runner');
    expect(runnerTaskBlock(online, '  ', 'Round it down.')).toBe('Needs a title');
    expect(runnerTaskBlock(online, 'Round the tax', '\n')).toBe('Needs a description');
    // A draft written for This computer can be longer than the hub takes.
    expect(runnerTaskBlock(online, 'x'.repeat(201), 'Round it down.')).toBe('Title too long');
    expect(runnerTaskBlock(online, 'Round the tax', 'x'.repeat(65_537))).toBe('Description too long');
  });

  it('sends the hub a creation it accepts, with the text trimmed: from a description, an issue, or a pull request opened as a task', () => {
    const repositoryId = 'github:4242';
    const repositoryName = 'acme/billing';
    const first = taskCreateInput({ title: ' Round the tax ', prompt: 'Round it down.\n', repositoryId, repositoryName });
    expect(first).toMatchObject({ op: 'createTask', input: { title: 'Round the tax', prompt: 'Round it down.', repositoryId, repositoryName } });
    const issue = taskCreateInput({ title: 'Coupons round up', prompt: ' ', repositoryId, repositoryName, issue: 3 });
    expect(issue).toMatchObject({ op: 'createTask', input: { prompt: '', issue: 3 } });
    const pull = taskCreateInput({ title: '', prompt: '', repositoryId, repositoryName, pullRequest: 12 });
    expect(pull).toEqual({ op: 'openPullRequest', input: { taskId: expect.any(String), repositoryId, repositoryName, number: 12 } });
  });

  it('takes an issue\'s task with no instructions of its own, but not without a title', () => {
    const online = at(runner('linux-runner', 'ONLINE'));
    expect(runnerTaskBlock(online, 'Coupons round up', '', { promptOptional: true })).toBeUndefined();
    expect(runnerTaskBlock(online, ' ', '', { promptOptional: true })).toBe('Needs a title');
  });
});
