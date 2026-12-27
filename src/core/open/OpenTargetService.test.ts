import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import type { OpenTargetAppId, Repository, WorktreeRecord } from '../../shared/contracts';
import { git } from '../git/gitCli';
import { GitIgnoreChecks } from '../git/gitIgnores';
import {
  createNodeOpenTargetHost,
  OpenTargetService,
  type OpenTargetHost
} from './OpenTargetService';

describe('OpenTargetService', () => {
  it.runIf(process.platform !== 'win32')(
    'refuses descriptor copy when the selected file is replaced by a symlink',
    async () => {
      const directory = await testDirectory('task-monki-open-copy-');
      const worktree = path.join(directory, 'worktree');
      const outside = path.join(directory, 'outside.txt');
      const selected = path.join(worktree, 'selected.txt');
      await fs.mkdir(worktree);
      await fs.writeFile(outside, 'outside secret', 'utf8');
      await fs.symlink(outside, selected);

      await expect(
        createNodeOpenTargetHost().readFile(selected, worktree, 512 * 1024)
      ).rejects.toThrow('could not be opened safely');
      await expect(fs.readFile(outside, 'utf8')).resolves.toBe('outside secret');
    }
  );

  it('detects an editor from PATH and opens a worktree file with line and column', async () => {
    const host = new FakeOpenTargetHost({
      '/bin/code': executable(),
      '/repo': directory(),
      '/worktree': directory(),
      '/worktree/src': directory(),
      '/worktree/src/app.ts': file('const value = 1;\n')
    });
    const service = new OpenTargetService(host);
    const context = testContext();

    const inspection = await service.inspect(
      {
        target: {
          type: 'worktreeFile',
          worktreeId: 'worktree-1',
          relativePath: 'src/app.ts',
          line: 12,
          column: 4
        }
      },
      context
    );

    expect(inspection.preferredAppId).toBe('vscode');
    expect(inspection.canCopyFileContents).toBe(true);

    await expect(
      service.execute(
        {
          action: 'open',
          appId: 'vscode',
          target: {
            type: 'worktreeFile',
            worktreeId: 'worktree-1',
            relativePath: 'src/app.ts',
            line: 12,
            column: 4
          }
        },
        context
      )
    ).resolves.toMatchObject({ ok: true });

    expect(host.launched).toEqual([
      {
        executable: '/bin/code',
        argv: ['--goto', '/worktree/src/app.ts:12:4'],
        cwd: '/worktree'
      }
    ]);
  });

  it('reuses the detected editors while the menu opens again within a minute', async () => {
    const host = new FakeOpenTargetHost({
      '/bin/code': executable(),
      '/repo': directory(),
      '/worktree': directory()
    });
    const service = new OpenTargetService(host);
    const target = { target: { type: 'worktree' as const, worktreeId: 'worktree-1' } };

    const first = await service.inspect(target, testContext());
    const probes = host.accessCalls;
    const second = await service.inspect(target, testContext());

    expect(first.apps.map((app) => app.id)).toEqual(['vscode', 'default']);
    expect(second.apps).toEqual(first.apps);
    // Only the target is checked again, never each editor's install locations.
    expect(host.accessCalls - probes).toBeLessThan(probes);
  });

  it('rejects worktree file targets that escape the recorded root', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory()
    }));

    await expect(
      service.inspect(
        {
          target: {
            type: 'worktreeFile',
            worktreeId: 'worktree-1',
            relativePath: '../outside.txt'
          }
        },
        testContext()
      )
    ).rejects.toThrow(/escapes/);
  });

  it('rejects existing worktree file targets whose real path escapes the recorded root', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost(
      {
        '/repo': directory(),
        '/worktree': directory(),
        '/worktree/link.ts': file('outside\n')
      },
      {
        realpaths: {
          '/worktree': '/worktree',
          '/worktree/link.ts': '/outside/link.ts'
        }
      }
    ));

    await expect(
      service.inspect(
        {
          target: {
            type: 'worktreeFile',
            worktreeId: 'worktree-1',
            relativePath: 'link.ts'
          }
        },
        testContext()
      )
    ).rejects.toThrow(/escapes/);
  });

  it('rechecks repository availability and worktree ownership when an action executes', async () => {
    const host = new FakeOpenTargetHost({ '/repo': directory(), '/worktree': directory() });
    const service = new OpenTargetService(host);
    const context = testContext();
    const repositoryTarget = { type: 'repository' as const, repositoryId: 'repository-1' };
    await service.inspect({ target: repositoryTarget }, context);
    const repository = (await context.getRepository('repository-1'))!;
    repository.status = 'DISCONNECTED';
    await expect(service.execute({ action: 'open', target: repositoryTarget }, context))
      .resolves.toMatchObject({ ok: false, message: 'The project is disconnected.' });
    expect(host.defaults).toEqual([]);

    const worktreeTarget = { type: 'worktree' as const, worktreeId: 'worktree-1', taskId: 'task-1' };
    await service.inspect({ target: worktreeTarget }, context);
    const worktree = (await context.getWorktree('worktree-1'))!;
    worktree.worktreePath = '/moved-worktree';
    await expect(service.execute({ action: 'copyPath', target: worktreeTarget }, context))
      .resolves.toMatchObject({ ok: true, clipboardText: '/moved-worktree' });
    worktree.taskId = 'another-task';
    await expect(service.execute({ action: 'copyPath', target: worktreeTarget }, context))
      .resolves.toMatchObject({ ok: false, message: 'Worktree is not recorded by Task Monki.' });
  });

  it.each([
    ['INVALID', true],
    ['MISSING', true],
    ['MISSING', false]
  ] as const)('keeps recorded %s repository path actions available when the folder exists: %s', async (status, exists) => {
    const host = new FakeOpenTargetHost({ '/': directory(), ...(exists ? { '/repo': directory() } : {}) });
    const service = new OpenTargetService(host);
    const context = testContext();
    (await context.getRepository('repository-1'))!.status = status;
    const target = { type: 'repository' as const, repositoryId: 'repository-1' };

    await expect(service.inspect({ target }, context)).resolves.toMatchObject({
      canOpen: exists,
      canReveal: true,
      terminals: []
    });
    await expect(service.execute({ target, action: 'copyPath' }, context))
      .resolves.toEqual({ ok: true, clipboardText: '/repo' });
    await expect(service.execute({ target, action: 'reveal' }, context))
      .resolves.toEqual({ ok: true });
    expect(host.reveals).toEqual([exists ? '/repo' : '/']);
    await expect(service.execute({ target, action: 'open' }, context))
      .resolves.toMatchObject({ ok: exists });
    expect(host.defaults).toEqual(exists ? ['/repo'] : []);
  });

  it('keeps path actions available when file contents cannot be read safely', async () => {
    const host = new FakeOpenTargetHost({
      '/worktree': directory(),
      '/worktree/locked.txt': file('private')
    });
    vi.spyOn(host, 'readFile').mockRejectedValue(new Error('File could not be opened safely.'));
    const service = new OpenTargetService(host);
    const target = { type: 'worktreeFile' as const, worktreeId: 'worktree-1', relativePath: 'locked.txt' };
    const context = testContext();

    await expect(service.inspect({ target }, context)).resolves.toMatchObject({
      canOpen: true,
      canReveal: true,
      canCopyFileContents: false,
      copyFileContentsDisabledReason: 'File could not be opened safely.'
    });
    await expect(service.execute({ target, action: 'copyPath' }, context))
      .resolves.toEqual({ ok: true, clipboardText: '/worktree/locked.txt' });
    await expect(service.execute({ target, action: 'copyFileContents' }, context))
      .resolves.toEqual({ ok: false, message: 'File could not be opened safely.' });
  });

  it('keeps missing files usable for copy path and reveal parent fallbacks', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory(),
      '/worktree/src': directory()
    }));

    const inspection = await service.inspect(
      {
        target: {
          type: 'worktreeFile',
          worktreeId: 'worktree-1',
          relativePath: 'src/deleted.ts'
        }
      },
      testContext()
    );

    expect(inspection.canOpen).toBe(false);
    expect(inspection.canReveal).toBe(true);
    expect(inspection.canCopyFileContents).toBe(false);
    expect(inspection.copyFileContentsDisabledReason).toBe('File is missing.');

    const copy = await service.execute(
      {
        action: 'copyPath',
        target: {
          type: 'worktreeFile',
          worktreeId: 'worktree-1',
          relativePath: 'src/deleted.ts'
        }
      },
      testContext()
    );
    expect(copy).toMatchObject({
      ok: true,
      clipboardText: '/worktree/src/deleted.ts'
    });
  });

  it('opens recorded repositories with the default app fallback', async () => {
    const host = new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory()
    });
    const service = new OpenTargetService(host);

    await expect(
      service.execute(
        {
          action: 'open',
          appId: 'default',
          target: {
            type: 'repository',
            repositoryId: 'repository-1'
          }
        },
        testContext()
      )
    ).resolves.toMatchObject({ ok: true });

    expect(host.defaults).toEqual(['/repo']);
  });

  const TERMINAL = '/System/Applications/Utilities/Terminal.app';
  const HOSTILE = '/work/it\'s "my"; $(touch x) `folder`';
  const inWorktree = (appId?: OpenTargetAppId) => ({ action: 'openTerminal' as const, ...(appId ? { appId } : {}), target: { type: 'worktree' as const, taskId: 'task-1', worktreeId: 'worktree-1' } });

  it('offers the terminals that a Mac has and opens the chosen one in the folder, whatever the folder is called', async () => {
    const host = new FakeOpenTargetHost({ [TERMINAL]: directory(), '/Applications/Ghostty.app': directory(), '/repo': directory(), [HOSTILE]: directory() });
    const service = new OpenTargetService(host);
    const context = testContext({ worktreePath: HOSTILE });
    const inspection = await service.inspect(inWorktree(), context);
    expect(inspection.terminals).toEqual([{ id: 'terminal', label: 'Terminal' }, { id: 'ghostty', label: 'Ghostty' }]);
    await expect(service.execute(inWorktree('ghostty'), context)).resolves.toEqual({ ok: true });
    await expect(service.execute(inWorktree(), context)).resolves.toEqual({ ok: true });
    expect(host.launched).toEqual([
      { executable: 'open', argv: ['-a', '/Applications/Ghostty.app', HOSTILE], cwd: HOSTILE },
      { executable: 'open', argv: ['-a', TERMINAL, HOSTILE], cwd: HOSTILE }
    ]);
    await expect(service.execute(inWorktree('iterm'), context)).resolves.toEqual({ ok: false, message: 'This terminal is not installed any more.' });
  });

  it('gives each Linux terminal the folder as one argument, and names the system\'s own only where it knows no other', async () => {
    const folder = { '/repo': directory(), [HOSTILE]: directory() };
    const known = new FakeOpenTargetHost({ ...folder, '/bin/konsole': executable(), '/bin/kitty': executable(), '/bin/x-terminal-emulator': executable() }, { platform: 'linux' });
    const service = new OpenTargetService(known);
    const context = testContext({ worktreePath: HOSTILE });
    expect((await service.inspect(inWorktree(), context)).terminals.map(({ id }) => id)).toEqual(['konsole', 'kitty']);
    await service.execute(inWorktree('konsole'), context);
    await service.execute(inWorktree('kitty'), context);
    expect(known.launched).toEqual([
      { executable: '/bin/konsole', argv: ['--workdir', HOSTILE], cwd: HOSTILE },
      { executable: '/bin/kitty', argv: ['--directory', HOSTILE], cwd: HOSTILE }
    ]);
    const other = new FakeOpenTargetHost({ ...folder, '/bin/x-terminal-emulator': executable() }, { platform: 'linux' });
    await new OpenTargetService(other).execute(inWorktree(), context);
    expect(other.launched).toEqual([{ executable: '/bin/x-terminal-emulator', argv: [], cwd: HOSTILE }]);
  });

  it('detects and opens Windows editors from PATH with PATHEXT', async () => {
    const host = new FakeOpenTargetHost(
      {
        'C:\\Users\\person\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.CMD': executable(),
        'C:\\repo': directory(),
        'C:\\worktree': directory(),
        'C:\\worktree\\src': directory(),
        'C:\\worktree\\src\\app.ts': file('const value = 1;\n')
      },
      {
        env: {
          PATH: 'C:\\Users\\person\\AppData\\Local\\Programs\\Microsoft VS Code\\bin',
          PATHEXT: '.EXE;.CMD',
          LOCALAPPDATA: 'C:\\Users\\person\\AppData\\Local'
        },
        platform: 'win32'
      }
    );
    const service = new OpenTargetService(host);
    const context = testContext({
      repositoryPath: 'C:\\repo',
      worktreePath: 'C:\\worktree'
    });

    const inspection = await service.inspect(
      {
        target: {
          type: 'worktreeFile',
          worktreeId: 'worktree-1',
          relativePath: 'src/app.ts',
          line: 8,
          column: 2
        }
      },
      context
    );

    expect(inspection.preferredAppId).toBe('vscode');
    expect(inspection.revealLabel).toBe('Reveal in File Explorer');
    expect(inspection.apps.find((app) => app.id === 'vscode')).toMatchObject({ label: 'VS Code' });

    await expect(
      service.execute(
        {
          action: 'open',
          appId: 'vscode',
          target: {
            type: 'worktreeFile',
            worktreeId: 'worktree-1',
            relativePath: 'src/app.ts',
            line: 8,
            column: 2
          }
        },
        context
      )
    ).resolves.toMatchObject({ ok: true });

    expect(host.launched).toEqual([
      {
        executable: 'C:\\Users\\person\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.CMD',
        argv: ['--goto', 'C:\\worktree\\src\\app.ts:8:2'],
        cwd: 'C:\\worktree'
      }
    ]);
  });

  it('opens worktrees in Windows Terminal when wt is available', async () => {
    const host = new FakeOpenTargetHost(
      {
        'C:\\Windows\\System32\\wt.EXE': executable(),
        'C:\\repo': directory(),
        'C:\\worktree': directory()
      },
      {
        env: {
          PATH: 'C:\\Windows\\System32',
          PATHEXT: '.EXE;.CMD'
        },
        platform: 'win32'
      }
    );
    const service = new OpenTargetService(host);
    const context = testContext({
      repositoryPath: 'C:\\repo',
      worktreePath: 'C:\\worktree'
    });

    const inspection = await service.inspect(
      {
        target: {
          type: 'worktree',
          taskId: 'task-1',
          worktreeId: 'worktree-1'
        }
      },
      context
    );

    expect(inspection.terminals).toEqual([{ id: 'windows-terminal', label: 'Windows Terminal' }]);
    await expect(
      service.execute(
        {
          action: 'openTerminal',
          target: {
            type: 'worktree',
            taskId: 'task-1',
            worktreeId: 'worktree-1'
          }
        },
        context
      )
    ).resolves.toMatchObject({ ok: true });

    expect(host.launched).toEqual([
      {
        executable: 'C:\\Windows\\System32\\wt.EXE',
        // It ends a command at a semicolon, which a folder can have in its name, so it gets none.
        argv: ['-d', '.'],
        cwd: 'C:\\worktree'
      }
    ]);
  });

  it('rejects repository targets that are not recorded by Task Monki', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost({
      '/repo': directory(),
      '/outside': directory(),
      '/worktree': directory()
    }));

    await expect(
      service.inspect(
        {
          target: {
            type: 'repository',
            repositoryId: 'outside-repository'
          }
        },
        testContext()
      )
    ).rejects.toThrow(/not recorded/);
  });

  it('copies safe UTF-8 files but blocks binary contents', async () => {
    const host = new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory(),
      '/worktree/src': directory(),
      '/worktree/src/app.ts': file('hello\n'),
      '/worktree/src/image.bin': file(Buffer.from([1, 0, 2]))
    });
    const service = new OpenTargetService(host);

    await expect(
      service.execute(
        {
          action: 'copyFileContents',
          target: {
            type: 'worktreeFile',
            worktreeId: 'worktree-1',
            relativePath: 'src/app.ts'
          }
        },
        testContext()
      )
    ).resolves.toMatchObject({
      ok: true,
      clipboardText: 'hello\n'
    });

    const binary = await service.execute(
      {
        action: 'copyFileContents',
        target: {
          type: 'worktreeFile',
          worktreeId: 'worktree-1',
          relativePath: 'src/image.bin'
        }
      },
      testContext()
    );

    expect(binary).toMatchObject({
      ok: false,
      message: 'Binary file contents cannot be copied.'
    });
  });

  it('preserves special relative-path characters instead of trimming them', async () => {
    const host = new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory(),
      '/worktree/src': directory(),
      '/worktree/src/file with trailing space.ts ': file('space-sensitive\n')
    });
    const service = new OpenTargetService(host);

    const copy = await service.execute(
      {
        action: 'copyFileContents',
        target: {
          type: 'worktreeFile',
          worktreeId: 'worktree-1',
          relativePath: 'src/file with trailing space.ts '
        }
      },
      testContext()
    );

    expect(copy).toMatchObject({
      ok: true,
      clipboardText: 'space-sensitive\n'
    });
  });
});

describe('OpenTargetService worktree file reads', () => {
  const read = (service: OpenTargetService, relativePath: string, taskId = 'task-1') =>
    service.readWorktreeFile({ taskId, worktreeId: 'worktree-1', relativePath }, testContext());

  it('returns the text with the Git blob id a captured diff records for the same bytes', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory(),
      '/worktree/src': directory(),
      '/worktree/src/app.ts': file('hello\n')
    }));

    // `git hash-object` of "hello\n".
    await expect(read(service, 'src/app.ts')).resolves.toEqual({
      status: 'TEXT',
      text: 'hello\n',
      blobSha1: 'ce013625030ba8dba906f756967f9e9ca394464a'
    });
  });

  it('says why a path has no text to show instead of failing', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost({
      '/repo': directory(),
      '/worktree': directory(),
      '/worktree/src': directory(),
      '/worktree/image.bin': file(Buffer.from([1, 0, 2])),
      '/worktree/latin1.txt': file(Buffer.from([0x63, 0x61, 0x66, 0xe9])),
      '/worktree/huge.txt': file(Buffer.alloc(512 * 1024 + 1, 0x61))
    }));

    await expect(read(service, 'gone.ts')).resolves.toEqual({ status: 'MISSING' });
    await expect(read(service, 'src')).resolves.toEqual({ status: 'NOT_FILE' });
    await expect(read(service, 'image.bin')).resolves.toEqual({ status: 'BINARY' });
    await expect(read(service, 'latin1.txt')).resolves.toEqual({ status: 'BINARY' });
    await expect(read(service, 'huge.txt')).resolves.toEqual({ status: 'TOO_LARGE' });
  });

  it('refuses paths outside the worktree and worktrees of another task, and reads nothing through a link out', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost(
      {
        '/repo': directory(),
        '/worktree': directory(),
        '/worktree/link.ts': file('outside\n'),
        '/worktree/app.ts': file('inside\n')
      },
      { realpaths: { '/worktree/link.ts': '/outside/link.ts' } }
    ));

    await expect(read(service, '../outside.txt')).rejects.toThrow(/escapes/);
    await expect(read(service, '/etc/passwd')).rejects.toThrow(/Relative file path/);
    await expect(read(service, 'link.ts')).resolves.toEqual({ status: 'NOT_FILE' });
    await expect(read(service, 'app.ts', 'task-2')).rejects.toThrow(/not recorded/);
    await expect(read(service, 'app.ts', '')).rejects.toThrow(/required/);
  });

  it('does not read through a symlink that stays inside the worktree', async () => {
    const service = new OpenTargetService(new FakeOpenTargetHost(
      {
        '/repo': directory(),
        '/worktree': directory(),
        '/worktree/alias.ts': file('target\n'),
        '/worktree/target.ts': file('target\n')
      },
      { realpaths: { '/worktree/alias.ts': '/worktree/target.ts' } }
    ));

    await expect(read(service, 'alias.ts')).resolves.toEqual({ status: 'NOT_FILE' });
    await expect(read(service, 'target.ts')).resolves.toMatchObject({ status: 'TEXT' });
  });

  it.runIf(process.platform !== 'win32')(
    'keeps a byte order mark and CRLF endings, and refuses a symlink out of a real worktree',
    async () => {
      const directoryPath = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-worktree-read-'));
      const worktreePath = path.join(directoryPath, 'worktree');
      await fs.mkdir(worktreePath);
      await fs.writeFile(path.join(worktreePath, 'bom.txt'), '﻿first\r\nsecond\r\n', 'utf8');
      await fs.writeFile(path.join(directoryPath, 'secret.txt'), 'outside secret', 'utf8');
      await fs.symlink(path.join(directoryPath, 'secret.txt'), path.join(worktreePath, 'secret.txt'));
      const service = new OpenTargetService(createNodeOpenTargetHost());
      const readReal = (relativePath: string) => service.readWorktreeFile(
        { taskId: 'task-1', worktreeId: 'worktree-1', relativePath },
        testContext({ worktreePath })
      );

      try {
        await expect(readReal('bom.txt')).resolves.toMatchObject({ status: 'TEXT', text: '﻿first\r\nsecond\r\n' });
        await expect(readReal('secret.txt')).resolves.toEqual({ status: 'NOT_FILE' });
      } finally {
        await fs.rm(directoryPath, { recursive: true, force: true });
      }
    }
  );

  // Anyone can commit a link: a missing file that reads as missing, beside an existing one that
  // fails, would tell whether a path outside the worktree exists.
  it.runIf(process.platform !== 'win32')(
    'says the same of every link, file or folder, whether what it names outside the worktree is there or not',
    async () => {
      const directoryPath = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-worktree-read-'));
      const worktreePath = path.join(directoryPath, 'worktree');
      await fs.mkdir(path.join(worktreePath, 'src'), { recursive: true });
      await fs.writeFile(path.join(worktreePath, 'src', 'app.ts'), 'inside\n');
      await fs.mkdir(path.join(directoryPath, 'home', '.ssh'), { recursive: true });
      await fs.writeFile(path.join(directoryPath, 'home', '.ssh', 'id_ed25519'), 'key');
      await fs.symlink(path.join(directoryPath, 'home', '.ssh', 'id_ed25519'), path.join(worktreePath, 'present'));
      await fs.symlink(path.join(directoryPath, 'home', '.ssh', 'id_rsa'), path.join(worktreePath, 'absent'));
      await fs.symlink(path.join(directoryPath, 'home', '.ssh'), path.join(worktreePath, 'folder'));
      await fs.symlink(path.join(directoryPath, 'home', '.gnupg'), path.join(worktreePath, 'gone'));
      await fs.symlink(path.join(worktreePath, 'src'), path.join(worktreePath, 'inner'));
      const service = new OpenTargetService(createNodeOpenTargetHost());
      const readReal = (relativePath: string) => service.readWorktreeFile(
        { taskId: 'task-1', worktreeId: 'worktree-1', relativePath },
        testContext({ worktreePath })
      );

      try {
        for (const relativePath of ['present', 'absent', 'folder/id_ed25519', 'folder/id_rsa', 'gone/key', 'inner/app.ts']) {
          await expect(readReal(relativePath), relativePath).resolves.toEqual({ status: 'NOT_FILE' });
        }
        await expect(readReal('src/app.ts')).resolves.toMatchObject({ status: 'TEXT', text: 'inside\n' });
        await expect(readReal('src/app.ts/more')).resolves.toEqual({ status: 'MISSING' });
        await expect(readReal('nothing/here.ts')).resolves.toEqual({ status: 'MISSING' });
      } finally {
        await fs.rm(directoryPath, { recursive: true, force: true });
      }
    }
  );

  // The files Git ignores can hold secrets, as a local environment file does.
  it('reads no file of Git\'s own and none Git ignores, whether it is there or not, but tracked and new files alike', async () => {
    const directoryPath = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-worktree-read-'));
    const repositoryPath = path.join(directoryPath, 'repository');
    const worktreePath = path.join(directoryPath, 'worktree');
    const commit = { env: { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' } };
    try {
      await fs.mkdir(path.join(repositoryPath, 'logs'), { recursive: true });
      await git(repositoryPath, ['init', '--quiet']);
      // Git for Windows checks text out with CRLF by default.
      await git(repositoryPath, ['config', 'core.autocrlf', 'false']);
      await fs.writeFile(path.join(repositoryPath, '.gitignore'), '.env*\nlogs/\n/:/\n');
      await fs.writeFile(path.join(repositoryPath, 'logs', 'kept.log'), 'tracked\n');
      await git(repositoryPath, ['add', '.gitignore']);
      await git(repositoryPath, ['add', '--force', 'logs/kept.log']);
      await git(repositoryPath, ['commit', '--quiet', '-m', 'Start'], commit);
      await git(repositoryPath, ['worktree', 'add', '--quiet', '-b', 'task', worktreePath]);
      await fs.writeFile(path.join(worktreePath, '.env.local'), 'TOKEN=secret\n');
      await fs.writeFile(path.join(worktreePath, 'logs', 'run.log'), 'local\n');
      await fs.writeFile(path.join(worktreePath, 'new.ts'), 'new\n');
      // An ignored folder whose name Git's pathspec magic would read as "from the top". No Windows
      // file name holds a colon, so there it stays a path that is not there.
      if (process.platform !== 'win32') {
        await fs.mkdir(path.join(worktreePath, ':'));
        await fs.writeFile(path.join(worktreePath, ':', 'plain'), 'ignored\n');
      }
      const ignoreChecks = new GitIgnoreChecks();
      const service = new OpenTargetService(createNodeOpenTargetHost());
      const readReal = (relativePath: string) => service.readWorktreeFile(
        { taskId: 'task-1', worktreeId: 'worktree-1', relativePath },
        testContext({ worktreePath, gitIgnores: (root, relative) => ignoreChecks.ignores(root, relative) })
      );

      // Asked together, as a review reads, each is judged on its own.
      const refused = ['.git', '.GIT', '.Git/HEAD', 'src/.git/config', '.env.local', '.env.missing', 'logs/run.log', ':/plain'];
      const reads = await Promise.all([...refused, 'logs/kept.log', 'new.ts'].map(readReal));
      expect(reads.slice(0, refused.length)).toEqual(refused.map(() => ({ status: 'NOT_FILE' })));
      expect(reads.slice(refused.length).map((read) => read.status)).toEqual(['TEXT', 'TEXT']);
      // A path Git cannot judge, such as one through a link, counts as ignored; those asked with it are judged alone.
      await fs.symlink('logs', path.join(worktreePath, 'linked'));
      expect(await Promise.all(['linked/kept.log', 'new.ts', '.env.local'].map((relative) => ignoreChecks.ignores(worktreePath, relative))))
        .toEqual([true, false, true]);
      // A tracked file Git's rules would ignore is the change's, as is a new one Git would add.
      await expect(readReal('logs/kept.log')).resolves.toMatchObject({ status: 'TEXT', text: 'tracked\n' });
      await expect(readReal('new.ts')).resolves.toMatchObject({ status: 'TEXT', text: 'new\n' });
    } finally {
      await fs.rm(directoryPath, { recursive: true, force: true });
    }
  });
});

type FakeEntry =
  | { type: 'file'; content: Buffer }
  | { type: 'directory' }
  | { type: 'executable' };

class FakeOpenTargetHost implements OpenTargetHost {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly launched: Array<{ executable: string; argv: string[]; cwd?: string }> = [];
  readonly defaults: string[] = [];
  readonly reveals: string[] = [];
  private readonly entries: Record<string, FakeEntry>;
  private readonly realpaths: Record<string, string>;

  constructor(
    entries: Record<string, FakeEntry>,
    options: {
      env?: NodeJS.ProcessEnv;
      platform?: NodeJS.Platform;
      realpaths?: Record<string, string>;
    } = {}
  ) {
    this.platform = options.platform ?? 'darwin';
    this.env = options.env ?? { PATH: '/bin' };
    this.entries = normalizeRecord(entries, this.platform);
    this.realpaths = normalizeRecord(options.realpaths ?? {}, this.platform);
  }

  async stat(filePath: string) {
    const entry = this.entries[normalize(filePath, this.platform)];
    if (!entry || entry.type === 'executable') {
      return null;
    }
    return {
      isFile: entry.type === 'file',
      isDirectory: entry.type === 'directory',
      size: entry.type === 'file' ? entry.content.byteLength : 0
    };
  }

  /** An entry whose real path is elsewhere is a link, whether or not what it names is there. */
  async lstat(filePath: string) {
    const name = normalize(filePath, this.platform);
    const entry = this.entries[name];
    if (this.realpaths[name] !== undefined) return { isSymbolicLink: true, isDirectory: false };
    return entry ? { isSymbolicLink: false, isDirectory: entry.type === 'directory' } : null;
  }

  async realpath(filePath: string) {
    return this.realpaths[normalize(filePath, this.platform)] ?? normalize(filePath, this.platform);
  }

  accessCalls = 0;

  async access(filePath: string) {
    this.accessCalls += 1;
    return Boolean(this.entries[normalize(filePath, this.platform)]);
  }

  async readFile(filePath: string) {
    const entry = this.entries[normalize(filePath, this.platform)];
    if (!entry || entry.type !== 'file') {
      throw new Error('File not found.');
    }
    return entry.content;
  }

  async launchExecutable(executable: string, argv: string[], cwd?: string) {
    this.launched.push({ executable, argv, cwd });
  }

  async openDefault(filePath: string) {
    this.defaults.push(filePath);
  }

  async reveal(filePath: string) {
    this.reveals.push(filePath);
  }

}

function testContext(input: { repositoryPath?: string; worktreePath?: string; gitIgnores?: (worktreePath: string, relativePath: string) => Promise<boolean> } = {}) {
  const repositoryPath = input.repositoryPath ?? '/repo';
  const worktreePath = input.worktreePath ?? '/worktree';
  const worktree = testWorktree({ repositoryPath, worktreePath });
  const repository: Repository = {
    id: 'repository-1',
    kind: 'FOLDER',
    name: 'repo',
    path: repositoryPath,
    status: 'AVAILABLE',
    remotes: [],
    createdAt: '2026-07-05T00:00:00.000Z',
    updatedAt: '2026-07-05T00:00:00.000Z'
  };
  return {
    async getRepository(id: string) {
      return repository.id === id ? repository : undefined;
    },
    async getWorktree(id: string) {
      return worktree.id === id ? worktree : undefined;
    },
    async getPreviewSource(): Promise<string> {
      throw new Error('The preview source is unavailable.');
    },
    gitIgnores: input.gitIgnores ?? (async () => false)
  };
}

function testWorktree(input: { repositoryPath?: string; worktreePath?: string } = {}): WorktreeRecord {
  return {
    id: 'worktree-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    repositoryId: 'repository-1',
    ownership: 'MANAGED' as const,
    worktreePath: input.worktreePath ?? '/worktree',
    branchName: 'codex/task',
    baseSha: 'abc123',
    status: 'PRESENT',
    createdAt: '2026-07-05T00:00:00.000Z',
    updatedAt: '2026-07-05T00:00:00.000Z'
  };
}

function file(content: string | Buffer): FakeEntry {
  return {
    type: 'file',
    content: Buffer.isBuffer(content) ? content : Buffer.from(content)
  };
}

function directory(): FakeEntry {
  return { type: 'directory' };
}

function executable(): FakeEntry {
  return { type: 'executable' };
}

function normalizeRecord<T>(record: Record<string, T>, platform: NodeJS.Platform): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [normalize(key, platform), value])
  );
}

function normalize(filePath: string, platform: NodeJS.Platform): string {
  const normalized = (platform === 'win32' ? path.win32 : path.posix).normalize(filePath);
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}
