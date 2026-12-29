import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { git } from '../core/git/gitCli';
import type { BotLead } from '../shared/bot';
import { openAccessKit } from './botAccessKit';
import { serveDesktopGitHub } from './desktopGitHub';
import type { FakeGitHubItem } from './fakeGitHub';
import { testDirectory } from './testDirectory';

export const PASSES: FakeGitHubItem['checks'] = [{ name: 'test', bucket: 'pass' }];

interface Made { review?: boolean; files?: Record<string, string> }

/** The main bot with tasks whose changes its agent made and another one reviewed. `host`: the project is on a private Git host that lends the person's access call by call. */
export async function openDeliveryKit(cleanups: Array<() => Promise<unknown>>, { host = true } = {}) {
  const desk = host ? await serveDesktopGitHub(await testDirectory('task-monki-delivery-'), (name, value) => vi.stubEnv(name, value)) : undefined;
  if (desk) {
    cleanups.push(() => desk.close());
    await desk.allow(['acme/shop']);
  }
  const s = await openAccessKit(cleanups, desk ? { gitHosts: desk.main } : {});
  // The watch would take each next step by itself, and here a test takes them one by one.
  vi.spyOn(s.service.bots!.watch, 'look').mockResolvedValue();
  const folder = s.environment.repository;
  await git(folder, ['config', 'user.name', 'Dana Reyes']);
  await git(folder, ['config', 'user.email', 'dana@example.com']);
  if (desk) {
    await desk.github.publish('acme', 'shop', folder);
    await git(folder, ['remote', 'add', 'origin', desk.url('acme', 'shop')]);
    await s.service.addRepository(folder);
  }
  const lead = async (taskId: string) => (await s.bots.get('leads', taskId))!;
  const pulls = () => desk!.api.requests().filter(({ method, path: at }) => method === 'POST' && /\/pulls$/u.test(at));
  const merges = () => desk!.api.requests().filter(({ method, path: at }) => method === 'PUT' && /\/merge$/u.test(at));
  const kit = {
    s, desk: desk!, folder, lead, pulls, merges,
    /** A task whose agent wrote a file and `files`, and whose review found nothing. */
    reviewed: async (title: string, { review = true, files = {} }: Made = {}): Promise<string> => {
      const taskId = await s.lead(title);
      await s.service.sendChatMessage({ taskId, id: randomUUID(), text: `${title}. [agent-test:complete] [agent-test:review-passes]` }, { fromBot: { botId: s.main.id, name: s.main.name, noteIds: [] } });
      await s.ended(taskId);
      for (const [file, text] of Object.entries(files)) {
        const at = path.join((await kit.worktree(taskId)).worktreePath, file);
        await fs.mkdir(path.dirname(at), { recursive: true });
        await fs.writeFile(at, text);
      }
      if (review) {
        await s.service.refreshEvidence({ taskId });
        await s.service.startReview({ taskId });
        await s.until(async () => {
          const { tasks, runs } = await s.tasks.snapshot();
          expect(runs.some((run) => run.taskId === taskId && run.mode === 'REVIEW' && run.status === 'COMPLETED')).toBe(true);
          expect(tasks.find(({ id }) => id === taskId)?.projection.agentReview?.status).toBe('PASSED');
        });
      }
      return taskId;
    },
    change: async (taskId: string): Promise<string> => {
      const { changeId, treeSha } = await s.service.refreshEvidence({ taskId });
      return changeId ?? treeSha!;
    },
    /** The bot read the change as it is and hands it in. Answers with what the bot is told. */
    hand: async (taskId: string, through: NonNullable<BotLead['deliver']>['through']): Promise<string> => {
      const change = await kit.change(taskId);
      await s.bots.changeLead(taskId, (current) => ({ ...current, deliver: { through, change, at: new Date().toISOString() } }));
      return s.service.bots!.delivery.next(await lead(taskId));
    },
    goOn: (taskId: string) => s.service.bots!.delivery.goOn(taskId),
    cards: async (taskId: string) => (await s.bots.list('questions', { task_id: taskId })).filter(({ kind }) => kind === 'STEP'),
    press: async (taskId: string, answer: string) => {
      const card = (await kit.cards(taskId)).find(({ state }) => state === 'OPEN')!;
      await s.operations.answerBotQuestion!({ id: card.id, index: card.answers.indexOf(answer) });
    },
    /** The person writes to the bot, which answers and calls no tool. */
    speak: async (words: string) => {
      await s.service.sendChatMessage({ taskId: s.main.taskId, id: randomUUID(), text: `${words} [agent-test:answer]`, settings: { runtimeId: 'deterministic-acp', model: 'deterministic', modelProvider: 'task-monki-test' } });
      await s.ended(s.main.taskId);
    },
    worktree: async (taskId: string) => (await s.service.getTaskDetail(taskId)).worktrees[0]!,
    /** The commit of its branch on the Git host. */
    out: async (taskId: string) => desk!.github.refSha('acme', 'shop', `refs/heads/${(await kit.worktree(taskId)).branchName}`),
    /** What the Git host says of its pull request from now on. */
    says: async (taskId: string, change: Partial<FakeGitHubItem> = { checks: PASSES }) => {
      const number = (await s.service.getTaskDetail(taskId)).pullRequests.find((pull) => pull.number)!.number!;
      const item = (await desk!.github.item('acme', 'shop', number))!;
      await desk!.github.setItem({ ...item, ...(change.checks ? { checksOf: await kit.out(taskId) } : {}), ...change });
      return number;
    },
    /** The change is out, open and ready, and its checks passed. */
    open: async (title: string, more: Made = {}): Promise<string> => {
      const taskId = await kit.reviewed(title, more);
      await kit.hand(taskId, 'MERGE');
      await kit.says(taskId);
      return taskId;
    },
    rows: async (taskId: string) => (await s.bots.logOfTask(s.main.id, taskId)).filter(({ kind }) => ['PUSHED', 'PR_OPENED', 'MERGED', 'NOT_MERGED', 'SENT_BACK'].includes(kind)).map(({ kind, note }) => `${kind} ${note}`),
    /** Somebody else puts a commit on the base. */
    baseMoves: async (file: string, text: string) => {
      const other = path.join(await testDirectory('task-monki-other-'), 'clone');
      await git(folder, ['clone', '-q', desk!.github.barePath('acme', 'shop'), other]);
      await fs.writeFile(path.join(other, file), text);
      await git(other, ['add', '-A']);
      await git(other, ['-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-qm', `Change ${file}`]);
      await git(other, ['push', '-q', 'origin', 'HEAD:main']);
    }
  };
  return kit;
}
