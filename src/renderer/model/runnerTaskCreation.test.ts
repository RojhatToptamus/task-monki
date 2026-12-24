import { describe, expect, it, vi } from 'vitest';
import type { RunnerCreation } from './runnerTask';
import { runnerTaskCreation } from './runnerTaskCreation';

class LostAnswer extends Error {}
const repositoryId = 'github:4242';
const repositoryName = 'acme/billing';
const input = { title: 'Round the tax', prompt: 'Round it down.', repositoryId, repositoryName };

describe('creating a task on a runner', () => {
  it('sends the same creation again after no answer while the text and repository are the same, and a new one otherwise', async () => {
    const creation = runnerTaskCreation((caught) => caught instanceof LostAnswer);
    const sent: RunnerCreation[] = [];
    const lose = vi.fn(async (_hostId: string, create: RunnerCreation) => { sent.push(create); throw new LostAnswer('The runner has not answered yet.'); });
    const apply = vi.fn(async (_hostId: string, create: RunnerCreation) => { sent.push(create); });

    await expect(creation.create(input, 'linux-runner', lose)).rejects.toThrow(LostAnswer);
    expect(creation.pending()).toEqual(input);
    // The same text again, even with spaces around it, is the same command and the same task.
    const created = await creation.create({ ...input, title: ' Round the tax ' }, 'linux-runner', apply);
    expect(sent[1]).toEqual(sent[0]);
    expect(created).toEqual({ hostId: 'linux-runner', taskId: sent[0]!.input.taskId });
    expect(creation.pending()).toBeUndefined();
    // Answered, the next creation is a new task.
    await creation.create(input, 'linux-runner', apply);
    expect(sent[2]!.input.taskId).not.toBe(sent[0]!.input.taskId);

    // After no answer, other text, or another repository, is another task.
    await expect(creation.create(input, 'linux-runner', lose)).rejects.toThrow(LostAnswer);
    await creation.create({ ...input, repositoryId: 'github:4243', repositoryName: 'acme/tax' }, 'billing-runner', apply);
    expect(sent[4]!.input.taskId).not.toBe(sent[3]!.input.taskId);

    // A pull request opened after no answer is another creation than a task with its title, and goes
    // again as the same one.
    await expect(creation.create({ ...input, pullRequest: 12 }, 'linux-runner', lose)).rejects.toThrow(LostAnswer);
    await creation.create({ ...input, pullRequest: 12 }, 'linux-runner', apply);
    expect(sent[6]).toEqual(sent[5]);
    expect(sent[5]).toEqual({ op: 'openPullRequest', input: { taskId: sent[5]!.input.taskId, repositoryId, repositoryName, number: 12, title: 'Round the tax' } });
  });

  it('forgets a creation the hub or the runner answered, and resends the unanswered one as it went', async () => {
    const creation = runnerTaskCreation((caught) => caught instanceof LostAnswer);
    const sent: RunnerCreation[] = [];
    await expect(creation.create(input, 'linux-runner', async () => { throw new Error('You may not do that on this task.'); })).rejects.toThrow('You may not');
    expect(creation.pending()).toBeUndefined();
    await expect(creation.resend(async () => undefined)).rejects.toThrow();

    const hosts: string[] = [];
    await expect(creation.create(input, 'linux-runner', async (hostId, create) => { hosts.push(hostId); sent.push(create); throw new LostAnswer(); }))
      .rejects.toThrow(LostAnswer);
    // To the runner it went to, whatever the runners list now.
    await creation.resend(async (hostId, create) => { hosts.push(hostId); sent.push(create); });
    expect(sent[1]).toBe(sent[0]);
    expect(hosts).toEqual(['linux-runner', 'linux-runner']);
  });

  it('holds nothing as pending while a send is still under way', async () => {
    const creation = runnerTaskCreation((caught) => caught instanceof LostAnswer);
    let answer!: () => void;
    const slow = (async () => new Promise<void>((resolve) => { answer = resolve; }));
    const created = creation.create(input, 'linux-runner', slow);
    expect(creation.pending()).toBeUndefined();
    answer();
    await created;
    expect(creation.pending()).toBeUndefined();
  });
});
