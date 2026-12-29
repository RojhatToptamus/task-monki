import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveBrowserSocketRoot } from '../core/browser/AgentBrowserRuntimePath';
import { ProgramDownloads } from '../core/programs/ProgramDownloads';
import type { BotHostOptions } from './deterministicBotHost';

/** Where a developer's checkout keeps the pinned browser: `programs/agent-browser` and `programs/chrome` of an app's profile, copied here. */
export const PROGRAMS = path.resolve('.local', 'programs');
const programs = new ProgramDownloads({ root: PROGRAMS });
export const hasBrowser = programs.entry('chrome') !== undefined && programs.entry('agent-browser') !== undefined;

/** Previews and the real browser for a host in `root`. `programsRoot`: where it is, or will be. */
export const withBrowser = (cleanups: Array<() => Promise<unknown>>, programsRoot = PROGRAMS): NonNullable<BotHostOptions['more']> => ({ paths, designDrafts }) => {
  const root = path.dirname(paths.profileRoot);
  const socketRoot = resolveBrowserSocketRoot(root);
  cleanups.push(() => fs.rm(socketRoot, { recursive: true, force: true }));
  return {
    previewEnabled: true, previewRoot: path.join(root, 'previews'), programsRoot, designBrowserScratchRoot: path.join(root, 'browser'), designBrowserSocketRoot: socketRoot,
    designRepositoryRoot: paths.designRepositoryRoot, designWorktreeRoot: paths.designWorktreeRoot, designDraftStore: designDrafts
  };
};
