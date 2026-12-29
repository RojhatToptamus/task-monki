import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { codexNode } from './codexNode';

afterEach(() => { vi.restoreAllMocks(); });

/** A home with one version of Node in it, laid out as nvm does. */
async function home() {
  const root = await fs.realpath(await testDirectory('tm-codex-node-'));
  const version = path.join(root, '.nvm', 'versions', 'node', 'v22.1.0');
  const [bin, packages] = [path.join(version, 'bin'), path.join(version, 'lib', 'node_modules')];
  await fs.mkdir(bin, { recursive: true });
  await fs.mkdir(path.join(packages, 'npm', 'bin'), { recursive: true });
  await fs.mkdir(path.join(version, 'etc'));
  const program = async (file: string, text = '#!/bin/sh\n') => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text, { mode: 0o755 }); };
  await program(path.join(bin, 'node'));
  vi.spyOn(os, 'homedir').mockReturnValue(root);
  return { root, version, bin, packages, program };
}

describe.skipIf(process.platform === 'win32')('the Node of Codex\'s commands', () => {
  it('gives its own programs and packages to read, and by their real path where the folder is a link in the home', async () => {
    const { root, version, bin, packages } = await home();
    // As Homebrew does it: the link moves with each update, so it has to stay a link.
    const outside = await fs.realpath(await testDirectory('tm-codex-linked-'));
    await fs.mkdir(path.join(outside, 'ruby-3.4.13'));
    const moves = path.join(outside, 'ruby');
    await fs.symlink(path.join(outside, 'ruby-3.4.13'), moves);
    const searchPath = ['/usr/bin-of-nobody', bin, moves].join(path.delimiter);
    expect(await codexNode(searchPath)).toEqual({ searchPath, readRoots: [bin, packages] });
    await fs.symlink(version, path.join(root, 'current'));
    expect(await codexNode([path.join(root, 'current', 'bin'), 'relative'].join(path.delimiter))).toEqual({ searchPath: [bin, 'relative'].join(path.delimiter), readRoots: [bin, packages] });
  });

  it('gives nothing for a starter, for a folder that the person shares with other programs, and for a Node that comes later', async () => {
    const { root, bin, packages, program } = await home();
    const starter = path.join(root, '.asdf', 'shims');
    await program(path.join(starter, 'node'));
    const linked = path.join(root, 'tools');
    await fs.mkdir(linked);
    await fs.symlink(path.join(bin, 'node'), path.join(linked, 'node'));
    await program(path.join(root, '.local', 'bin', 'node'));
    await fs.cp(packages, path.join(root, '.local', 'lib', 'node_modules'), { recursive: true });
    for (const first of [starter, linked, path.join(root, '.local', 'bin')]) {
      const searchPath = [first, bin].join(path.delimiter);
      expect(await codexNode(searchPath), first).toEqual({ searchPath, readRoots: [] });
    }
  });
});
