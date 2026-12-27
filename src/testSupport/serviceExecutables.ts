import os from 'node:os';
import path from 'node:path';
import { resolveClientToolMcpServerPath } from '../core/agent/clientTools/ClientToolBridge';
import type { PreviewHostLaunch } from '../core/preview/PreviewHost';

/** Where `previewHost.globalSetup.ts` names the run's build of the preview host's entry point. */
export const TEST_PREVIEW_HOST_ENV = 'TASK_MONKI_TEST_PREVIEW_HOST';

/** The run's build of the preview host's entry point. */
export function testPreviewHostModule(): string {
  const module = process.env[TEST_PREVIEW_HOST_ENV];
  if (!module) throw new Error(`${TEST_PREVIEW_HOST_ENV} is unset: the preview host is built by src/testSupport/previewHost.globalSetup.ts.`);
  return module;
}

/** The preview host a test starts. */
export function testPreviewHostLaunch(): PreviewHostLaunch {
  return {
    executable: process.execPath,
    module: testPreviewHostModule(),
    supervisor: path.join(path.dirname(require.resolve('previewhost')), 'supervisor.js')
  };
}

/**
 * The programs a test's service runs its owned children with, this Node and the checkout's own, and
 * a worktree folder in the test file's temporary folder, never the person's.
 */
export function testServiceExecutables() {
  return {
    // No test asks the shell of whoever runs it.
    loginPath: async () => process.env.PATH ?? '',
    worktreeRoot: path.join(os.tmpdir(), 'task-monki-worktrees'),
    previewHost: testPreviewHostLaunch(),
    clientToolMcpExecutablePath: process.execPath,
    clientToolMcpServerPath: resolveClientToolMcpServerPath({ isPackaged: false, resourcesPath: '', appPath: process.cwd() })
  };
}
