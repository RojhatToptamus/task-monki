import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAY, ledWork } from '../../testSupport/ledWork';
import { git } from '../git/gitCli';

describe('work of a bot that ended', () => {
  it('loses its folder after a week and its place in the list after a month, and never its branch or what the person has in it', async () => {
    const work = await ledWork();
    const task = async (title: string, file: string) => {
      const { task: made } = await work.lead(title);
      work.reviewPasses();
      await work.finish(made.id, { file });
      await work.reviewed(made.id);
      const commit = await work.service.createDeliveryCommit({ taskId: made.id });
      return { id: made.id, commit: commit.headSha!, tree: (await work.store.getCurrentWorktree(made.id))! };
    };
    const [clean, dirty, touched, open] = [await task('Clean', 'a.ts'), await task('Dirty', 'b.ts'), await task('Touched', 'c.ts'), await task('Open', 'd.ts')];
    for (const { id, commit } of [clean, dirty, touched]) await work.pull(id, { status: 'MERGED', checks: 'PASSING', head: commit });
    await work.watch.settled();
    expect(await Promise.all([clean, dirty, touched, open].map(async ({ id }) => (await work.leadOf(id)).state))).toEqual(['ENDED', 'ENDED', 'ENDED', 'LEADS']);
    await fs.writeFile(path.join(dirty.tree.worktreePath, 'notes.txt'), 'Not committed.\n');
    await work.pass(DAY);
    const { id: wrote } = await work.service.sendChatMessage({ taskId: touched.id, id: randomUUID(), text: 'One more thing.' });
    await work.working({ id: wrote, taskId: touched.id });
    await work.finish(touched.id, { file: null });

    const folders = () => Promise.all([clean, dirty, touched, open].map(({ tree }) => fs.stat(tree.worktreePath).then(() => true, () => false)));
    await work.pass(5 * DAY);
    await work.watch.settled();
    expect(await folders()).toEqual([true, true, true, true]);
    await work.pass(2 * DAY);
    await work.watch.settled();
    expect(await folders()).toEqual([false, true, true, true]);
    expect((await git(work.repositoryPath, ['rev-parse', `refs/heads/${clean.tree.branchName}`])).trim()).toBe(clean.commit);
    const rows = async () => (await work.bots.logPage((await work.bot()).id)).filter(({ note }) => note?.startsWith('Folder'));
    expect((await rows()).map(({ words, note }) => [words, note])).toEqual([['Clean', 'Folder removed. The branch is still there']]);

    await work.pass(24 * DAY);
    await work.watch.settled();
    const phases = Object.fromEntries((await work.store.snapshot()).tasks.map(({ title, workflowPhase }) => [title, workflowPhase]));
    expect(phases).toMatchObject({ Clean: 'ARCHIVED', Dirty: 'ARCHIVED', Touched: 'DONE' });
    expect(phases.Open).not.toBe('ARCHIVED');
    expect([await folders(), (await rows()).length]).toEqual([[false, true, true, true], 1]);
  }, 60_000);
});
