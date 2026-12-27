import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { ServerList } from './serverList';

async function read(file: string): Promise<ServerList> {
  const list = new ServerList();
  await list.load(file);
  return list;
}

it('opens the next start on the computer that showed last', async () => {
  const file = path.join(await testDirectory('task-monki-servers-'), 'servers.json');
  const list = await read(file);
  expect([list.names, list.shown]).toEqual([[], undefined]);
  await list.add(' my-server ');
  await list.add('me@10.0.0.4');
  await list.add('my-server');
  const next = await read(file);
  expect([next.names, next.shown]).toEqual([['my-server', 'me@10.0.0.4'], 'my-server']);
  await next.show(undefined);
  expect((await read(file)).shown).toBeUndefined();
  await next.show('my-server');
  await next.forget('my-server');
  const last = await read(file);
  expect([last.names, last.shown]).toEqual([['me@10.0.0.4'], undefined]);
});

it('keeps no name that ssh could read as an option, from the page or from a changed file, and shows none that was not added', async () => {
  const file = path.join(await testDirectory('task-monki-servers-'), 'servers.json');
  const list = await read(file);
  for (const name of ['-oProxyCommand=touch x', 'a b', '', undefined, 7]) await expect(list.add(name), String(name)).rejects.toThrow('ssh cannot use this name.');
  await expect(list.show('another')).rejects.toThrow('This server is not in the list.');
  await expect(fs.access(file)).rejects.toThrow('ENOENT');
  await fs.writeFile(file, JSON.stringify({ names: ['-lroot', 'my-server', 7, 'my-server'], shown: '-lroot' }));
  const changed = await read(file);
  expect([changed.names, changed.shown]).toEqual([['my-server'], undefined]);
  await fs.writeFile(file, '{');
  expect((await read(file)).names).toEqual([]);
});
