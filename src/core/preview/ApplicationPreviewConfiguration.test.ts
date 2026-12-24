import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { parseConfigurationFile, resolveConfigurationSources } from './ApplicationPreviewConfiguration';

it('rejects a file that breaks the Preview contract with Previewhost’s own reason, so the person can correct it', () => {
  const text = [
    'name: fixture',
    'type: environment',
    'primary: web',
    'services:',
    '  web:',
    '    type: command',
    '    cwd: .',
    '    command: [node, server.js]',
    '    dependsOn: [api]',
    ''
  ].join('\n');
  expect(() => parseConfigurationFile(text)).toThrow('The YAML does not match the Preview configuration format: Node web depends on missing node api.');
});

// A folder the file names in the worktree but reaches through a link out of it is not the
// worktree's.
it('says a folder is outside the worktree where its links lead out, whether or not their target is there', async () => {
  const base = await fs.realpath(await testDirectory('task-monki-sources-'));
  const worktree = path.join(base, 'worktree');
  await fs.mkdir(path.join(worktree, 'web'), { recursive: true });
  await fs.mkdir(path.join(base, 'elsewhere'));
  await fs.symlink(path.join(base, 'elsewhere'), path.join(worktree, 'linked'));
  await fs.symlink(path.join(base, 'gone'), path.join(worktree, 'dangling'));
  const service = (cwd: string) => ({ type: 'command', cwd, command: ['node', 'server.js'] });
  const text = JSON.stringify({
    name: 'fixture', type: 'environment', primary: 'web',
    services: { web: service('web'), linked: service('linked'), dangling: service('dangling/app'), absent: service('absent') }
  });
  const { sources } = await resolveConfigurationSources({ name: 'preview.yaml', text }, worktree, worktree, [], new Map());
  expect(Object.fromEntries(sources.map((source) => [source.service, Boolean(source.outsideWorktree)]))).toEqual({
    web: false, linked: true, dangling: true, absent: false
  });
});
