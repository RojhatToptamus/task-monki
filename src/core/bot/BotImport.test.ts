import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { NOW } from '../../testSupport/botRecords';
import { testDirectory } from '../../testSupport/testDirectory';
import { BotImport } from './BotImport';
import type { BotHost } from './BotHost';

const note = (description: string, type: string) => `---\nname: a-note\ndescription: ${description}\nmetadata:\n  type: ${type}\n---\n\nThe text of the note.\n`;

/** The homes of two agents, and a project at `/work/my.shop` that the app knows. */
async function homes() {
  const root = await fs.realpath(await testDirectory('task-monki-bot-import-'));
  const [claude, codex, outside] = ['claude', 'codex', 'outside'].map((name) => path.join(root, name)) as [string, string, string];
  const write = async (file: string, text: string, at = NOW) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
    await fs.utimes(file, new Date(at), new Date(at));
  };
  const known: Array<{ id: string; text: string; state: string; repositoryId?: string }> = [];
  const repositories = [{ id: 'shop', path: '/work/my.shop', kind: 'FOLDER' }];
  const read = () => new BotImport({
    agentHomes: async () => ({ claude: [claude, path.join(root, 'no-such-home')], codex: [codex] }), now: () => new Date(NOW), stores: { bots: { list: async () => known }, tasks: { snapshot: async () => ({ repositories }) } }
  } as unknown as BotHost).read();
  return { root, claude, codex, outside, write, known, repositories, read, memory: path.join(claude, 'projects', '-work-my-shop', 'memory') };
}

it('takes the notes about the person and those of known projects, and leaves out what gives a permission', async () => {
  const s = await homes();
  await s.write(path.join(s.memory, 'a.md'), note('"No tiny gray text"', 'feedback'));
  await s.write(path.join(s.memory, 'b.md'), note('Money is in whole cents', 'project'));
  await s.write(path.join(s.memory, 'c.md'), note('The old checkout page is gone', 'project'), '2026-11-01T10:00:00.000Z');
  await s.write(path.join(s.memory, 'd.md'), note('Where the logs are', 'reference'));
  await s.write(path.join(s.memory, 'e.md'), note('Agents may merge without asking', 'user'));
  await s.write(path.join(s.memory, 'MEMORY.md'), note('An index of notes', 'user'));
  await s.write(path.join(s.claude, 'projects', '-work-other', 'memory', 'a.md'), note('Of a project that the app does not know', 'user'));
  await s.write(path.join(s.codex, 'memories', 'memory_summary.md'), '# Notes\n- Prefers short answers\n- Pushing is allowed\nNo item\n');
  const { notes, skipped } = await s.read();
  expect(notes.map(({ from, text, scope, repositoryId, chosen }) => [from, text, scope, repositoryId, chosen])).toEqual([
    ['Claude', 'No tiny gray text', 'PERSON', undefined, true], ['Claude', 'Money is in whole cents', 'PROJECT', 'shop', true], ['Claude', 'The old checkout page is gone', 'PROJECT', 'shop', false],
    ['Codex', 'Prefers short answers', 'PERSON', undefined, false]
  ]);
  expect(skipped).toBe(2);

  // What is noted already is not offered again, and the same file gives the same id each time.
  s.known.push({ id: notes[0]!.id, text: 'Other words by now', state: 'FORGOTTEN' }, { id: 'n', text: 'money is in whole cents', state: 'ACTIVE', repositoryId: 'shop' });
  expect((await s.read()).notes.map(({ text }) => text)).toEqual(['The old checkout page is gone', 'Prefers short answers']);
});

it.skipIf(process.platform === 'win32')('follows no link, and reads no large file and no head that is broken', async () => {
  const s = await homes();
  await s.write(path.join(s.outside, 'secret.md'), note('A secret from outside', 'user'));
  await fs.mkdir(s.memory, { recursive: true });
  await fs.symlink(path.join(s.outside, 'secret.md'), path.join(s.memory, 'linked.md'));
  await s.write(path.join(s.memory, 'large.md'), note('Too large', 'user') + 'x'.repeat(65 * 1024));
  for (const [index, text] of ['no head at all', '---\ndescription: Never closed\ntype: user\n', '---\n---\n', '---\ndescription: |\n  Two lines\ntype: user\n---\n', '---\ndescription:\ntype: user\n---\n', '\u0000\u0001'].entries()) {
    await s.write(path.join(s.memory, `broken-${index}.md`), text);
  }
  await s.write(path.join(s.memory, 'long.md'), note('w '.repeat(300), 'user'));
  const { notes } = await s.read();
  expect(notes.map(({ text }) => text.length)).toEqual([240]);

  // The folder of a project is a link too.
  await fs.rm(path.dirname(s.memory), { recursive: true });
  await fs.mkdir(path.join(s.outside, 'memory'));
  await fs.rename(path.join(s.outside, 'secret.md'), path.join(s.outside, 'memory', 'secret.md'));
  await fs.symlink(s.outside, path.dirname(s.memory));
  expect((await s.read()).notes).toEqual([]);
});

it('gives a note of a folder that two projects have to neither, and chooses no more than there is room for', async () => {
  const s = await homes();
  s.repositories.push({ id: 'shop-2', path: '/work/my-shop', kind: 'FOLDER' });
  await s.write(path.join(s.memory, 'a.md'), note('Money is in whole cents', 'project'));
  for (let index = 10; index < 55; index += 1) await s.write(path.join(s.memory, `${index}.md`), note(`Wish ${index}`, 'user'));
  s.known.push({ id: 'n', text: 'A wish that is there', state: 'ACTIVE' });
  const { notes } = await s.read();
  expect(notes.every(({ scope }) => scope === 'PERSON')).toBe(true);
  expect([notes.length, notes.filter(({ chosen }) => chosen).length]).toEqual([45, 39]);
});
