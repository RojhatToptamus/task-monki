import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

const TIMEOUT = 25_000;
const WORDS = 'Can you tell me how the sync works and where it lives?';

async function scenario() {
  const s = await scenarios.create({ name: 'chat-names' });
  const task = async (id: string) => (await s.store.getTaskDetail(id)).task;
  /** The session's agent names it, as an ACP agent does. */
  const named = (taskId: string, sessionId: string, name: string) =>
    s.events.emit({ type: 'chat.named', taskId, payload: { sessionId, name }, at: new Date().toISOString() });
  const talk = async () => {
    const id = randomUUID();
    const { taskId } = await s.service.startTalk({ repositoryId: s.repositoryId, id, text: WORDS });
    const run = (await s.store.getRun((await settledMessage(s.service, taskId, id)).runId!))!;
    return { taskId, run };
  };
  const title = (taskId: string, expected: string) => vi.waitFor(async () => expect((await task(taskId)).title).toBe(expected));
  /** Long enough for a name that would be taken. */
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 100); });
  return { ...s, task, named, talk, title, settled };
}

describe('The name of a chat', () => {
  it('is its first words until its agent names it, once, and is the person\'s for good after that', async () => {
    const s = await scenario();
    const { taskId, run } = await s.talk();
    expect((await s.task(taskId)).title).toBe(WORDS);
    s.named(taskId, run.sessionId, '"How the sync works."');
    await s.title(taskId, 'How the sync works');
    s.named(taskId, run.sessionId, 'Another name');
    await s.settled();
    expect((await s.task(taskId)).title).toBe('How the sync works');

    const second = await s.talk();
    await s.service.renameTask({ taskId: second.taskId, title: 'Sync' });
    s.named(second.taskId, second.run.sessionId, 'How the sync works');
    await s.settled();
    expect((await s.task(second.taskId)).title).toBe('Sync');
  }, TIMEOUT);

  it('comes from the session that the chat began with, not from a side chat or a later agent', async () => {
    const s = await scenario();
    const { taskId, run } = await s.talk();
    await s.completeRun(run.id);
    await s.service.updateChat({ taskId, fresh: true });
    const later = await sendTurn(s.service, { taskId, text: 'Go on.' });
    expect(later.sessionId).not.toBe(run.sessionId);
    s.named(taskId, later.sessionId, 'A handover');
    await s.settled();
    expect((await s.task(taskId)).title).toBe(WORDS);
  }, TIMEOUT);

  it('names a task that the person gave no title, also after it was a chat, and never one with a pull request', async () => {
    const s = await scenario();
    const [open, delivered, typed] = [
      await s.service.createTask({ title: 'Round the total once', prompt: 'Round the total once', namedByFirstWords: true, repositoryId: s.repositoryId }),
      await s.service.createTask({ title: 'Round it', prompt: 'Round it', namedByFirstWords: true, repositoryId: s.repositoryId }),
      await s.service.createTask({ title: 'Round the total', prompt: 'Round the total', repositoryId: s.repositoryId })
    ];
    for (const task of [open, delivered, typed]) {
      const run = await sendTurn(s.service, { taskId: task.id });
      if (task === delivered) {
        await s.store.recordPullRequestSync({
          pullRequest: {
            taskId: run.taskId,
            iterationId: run.iterationId,
            worktreeId: run.worktreeId,
            number: 82,
            url: 'https://github.com/example/repo/pull/82',
            status: 'OPEN_READY',
            state: 'OPEN',
            isDraft: false,
            headRefName: 'round-it',
            headRefOid: 'head',
            baseRefName: 'main'
          },
          ci: {
            taskId: run.taskId,
            iterationId: run.iterationId,
            worktreeId: run.worktreeId,
            pullRequestNumber: 82,
            headSha: 'head',
            status: 'PASSING',
            requiredStatus: 'PASSING',
            totalCount: 1,
            pendingCount: 0,
            passingCount: 1,
            failingCount: 0,
            skippedCount: 0,
            canceledCount: 0,
            checkDetails: []
          },
          reviews: {
            taskId: run.taskId,
            iterationId: run.iterationId,
            worktreeId: run.worktreeId,
            pullRequestNumber: 82,
            headSha: 'head',
            status: 'NOT_REQUESTED'
          },
          merge: {
            taskId: run.taskId,
            iterationId: run.iterationId,
            worktreeId: run.worktreeId,
            pullRequestNumber: 82,
            headSha: 'head',
            status: 'NOT_MERGED'
          }
        });
      }
      s.named(task.id, run.sessionId, 'Rounding of totals');
    }
    await s.title(open.id, 'Rounding of totals');
    await s.settled();
    expect([(await s.task(delivered.id)).title, (await s.task(typed.id)).title]).toEqual(['Round it', 'Round the total']);

    const { taskId, run } = await s.talk();
    await s.completeRun(run.id);
    await s.service.makeTalkTask({ taskId });
    s.named(taskId, run.sessionId, 'How the sync works');
    await s.title(taskId, 'How the sync works');
  }, TIMEOUT);

  it('is asked for beside the turn where the agent sends none, and the person\'s own name wins while it is on its way', async () => {
    const s = await scenario();
    const answers: ((name: string | Error) => void)[] = [];
    const nameChat = vi.fn((_input: { words: string }) => new Promise<string | undefined>((resolve, reject) => {
      answers.push((name) => (typeof name === 'string' ? resolve(name) : reject(name)));
    }));
    Object.assign(s.agent, { nameChat });
    const [first, renamed, failed] = [await s.talk(), await s.talk(), await s.talk()];
    expect(nameChat.mock.calls.map(([input]) => input.words)).toEqual([WORDS, WORDS, WORDS]);
    await s.service.renameTask({ taskId: renamed.taskId, title: 'Sync' });
    answers[0]!('How the sync works');
    answers[1]!('How the sync works');
    answers[2]!(new Error('The limit is used up.'));
    await s.title(first.taskId, 'How the sync works');
    await s.settled();
    expect([(await s.task(renamed.taskId)).title, (await s.task(failed.taskId)).title]).toEqual(['Sync', WORDS]);
    // A failed name is nobody's trouble: the turn goes on as if none was asked.
    expect((await s.store.getRun(failed.run.id))!.status).toBe('RUNNING');
    await s.completeRun(first.run.id);
    await sendTurn(s.service, { taskId: first.taskId, text: 'And why?' });
    expect(nameChat).toHaveBeenCalledTimes(3);
  }, TIMEOUT);
});
