import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deterministicAcpEnvironment } from '../../testSupport/deterministicAcpHost';
import { openBotHost } from '../../testSupport/deterministicBotHost';
import { BOT_TEMPLATES } from '../../shared/botTemplates';
import { olderProfile } from '../../testSupport/olderProfile';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { configureGitExecutablePath, git } from '../git/gitCli';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  configureGitExecutablePath(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

async function open(git?: string, before?: (profile: string, repository: string) => Promise<unknown>) {
  const environment = await deterministicAcpEnvironment();
  await before?.(path.join(environment.root, 'profile'), environment.repository);
  if (git) {
    const persistence = await openTestPersistence(path.join(environment.root, 'profile'));
    await persistence.settings.update({ externalExecutables: { gitExecutablePath: git } });
    await persistence.close();
  }
  const host = await openBotHost(environment);
  cleanups.push(host.close);
  return { ...host, environment, bots: host.service.bots!.operations };
}

describe('a new person', () => {
  it('without Git at the start has the main bot as the setup ends, with no restart, and only one', async () => {
    const { service, bots } = await open('/nowhere/git');
    expect(await bots.listBots!()).toEqual([]);
    await service.updateAppSettings({ externalExecutables: { gitExecutablePath: null } });
    await service.updateAppSettings({ firstLaunchSetupCompleted: true });
    await service.updateAppSettings({ firstLaunchSetupCompleted: true });
    const [monki, ...others] = (await bots.listBots!())!;
    expect(monki).toMatchObject({ name: 'Monki', main: true, state: 'NEW' });
    expect(others).toEqual([]);

    // All that works for it runs already: the first press starts its first look.
    await bots.beginBot!({ botId: monki!.id, noteIds: [] });
    await vi.waitFor(async () => {
      const { runs } = await service.getTaskDetail(monki!.taskId);
      expect(runs.at(-1)?.endedAt).toBeDefined();
    }, { timeout: 30_000, interval: 50 });
  }, 90_000);

  it('gets a project out of a folder without Git, and no secret of it in the first commit', async () => {
    const { service, environment } = await open();
    const folder = path.join(environment.root, 'shop');
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'app.ts'), 'export {};\n');
    await fs.writeFile(path.join(folder, '.env'), 'KEY=1\n');
    await expect(service.addRepository(folder)).rejects.toThrow('Git could not read this folder as a repository.');
    expect(await service.planFolder({ path: folder })).toMatchObject({ kind: 'NO_GIT', files: 1, leftOut: [{ path: '.env', why: 'SECRET' }] });
    const project = await service.addRepository(await service.setUpGit({ path: folder, leaveOut: [], putIn: [] }));
    expect(project).toMatchObject({ name: 'shop', status: 'AVAILABLE' });
    expect((await git(folder, ['ls-tree', '-r', '--name-only', 'HEAD'])).trim().split('\n')).toEqual(['.gitignore', 'app.ts']);
  }, 90_000);
});

it('leaves a person with data of 0.8.0 all of it as it was, and asks before it looks after their open tasks', async () => {
  let before: unknown[] = [];
  const theirs = 'SELECT id, title, workflow_phase, current_run_id, agent_settings_json FROM tasks WHERE id != ? ORDER BY id';
  const { bots, persistence } = await open(undefined, async (profile, repository) => {
    const database = new DatabaseSync(await olderProfile(profile));
    database.prepare("UPDATE repositories SET path = ?, payload_json = json_set(payload_json, '$.path', ?) WHERE name = 'repo'").run(repository, repository);
    before = database.prepare(theirs).all('');
    database.close();
  });
  const [monki] = (await bots.listBots!())!;
  expect(monki).toMatchObject({ name: 'Monki', main: true, state: 'NEW' });
  const now = () => persistence.database.read((reader) => reader.all(theirs, [monki!.taskId]));
  expect(await now()).toEqual(before);

  await bots.beginBot!({ botId: monki!.id, noteIds: [] });
  const { questions } = (await bots.getBot!({ botId: monki!.id }))!;
  expect(questions).toMatchObject([{ words: 'Should I look after the two that are open?', answers: ['Yes, both', 'Leave them'] }]);
  await bots.answerBotQuestion!({ id: questions[0]!.id, index: 0 });
  expect((await bots.getBot!({ botId: monki!.id }))!.work.needs.concat((await bots.getBot!({ botId: monki!.id }))!.work.now).map(({ taskId }) => taskId).sort()).toEqual([...questions[0]!.about!.openTaskIds!].sort());
  // The bot has them now, and nothing about them changed.
  expect(await now()).toEqual(before);
}, 90_000);

it('gives a bot from a template the records that its text speaks of, and no right', async () => {
  const { service, bots, environment, persistence } = await open();
  const project = await service.addRepository(environment.repository);
  const { purpose } = BOT_TEMPLATES.find(({ id }) => id === 'factory')!;
  const { botId } = await bots.createBot!({ name: 'Factory', character: 'factory', purpose, template: 'factory', repositoryIds: [project.id], openAtMost: 2, every: 'DAY' });
  const page = (await bots.getBot!({ botId }))!;
  expect(page.bot).toMatchObject({ state: 'ON', starts: 'ANY', openAtMost: 2, always: [], access: 'ASK' });
  expect(page.promises).toMatchObject([{ every: 'DAY', state: 'OPEN' }]);
  expect(page.goals).toMatchObject([{ title: 'You merge 8 of 10', repositoryId: project.id, measure: { kind: 'MERGED' }, state: 'ACTIVE' }]);
  expect(await persistence.bots.list('permissions')).toEqual([]);
}, 90_000);
