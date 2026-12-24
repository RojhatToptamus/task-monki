import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { TEST_PREVIEW_HOST_ENV } from './serviceExecutables';

// The preview host's entry point, built once per run: tests start it as a child from TypeScript
// source, where `PREVIEW_HOST_MODULE` names a build that is not there. It is built inside this
// checkout's node_modules, so that it finds Previewhost as the built one does, in any environment;
// its path is in the environment, which test workers and the processes tests start inherit.
export default function setup(): () => void {
  const cache = path.resolve('node_modules/.cache');
  fs.mkdirSync(cache, { recursive: true });
  const root = fs.mkdtempSync(path.join(cache, 'task-monki-preview-host-'));
  const module = path.join(root, 'previewHostMain.js');
  buildSync({ entryPoints: ['src/core/preview/previewHostMain.ts'], outfile: module, bundle: true, packages: 'external', platform: 'node', format: 'cjs', target: 'node22', logLevel: 'error' });
  process.env[TEST_PREVIEW_HOST_ENV] = module;
  return () => fs.rmSync(root, { recursive: true, force: true });
}
