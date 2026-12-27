import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { afterThisRun } from './afterThisRun';

/**
 * The program of a server as it stands there, `node` beside `app`, built from this checkout for one test
 * file. Links lead to this checkout's packages, also from where a test unpacks it.
 */
export function buildServerProgram(version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version as string): { folder: string; relay: string; remove(): void } {
  const cache = path.resolve('node_modules/.cache');
  fs.mkdirSync(cache, { recursive: true });
  const folder = fs.mkdtempSync(path.join(cache, 'task-monki-server-'));
  // A host that still runs from it ends within a minute (`makeServerFolder`).
  afterThisRun('[ -d "$0" ] && sleep 60; rm -rf "$0"', folder);
  const files = ['core', 'host', 'shared'].flatMap((part) => (fs.readdirSync(path.join('src', part), { recursive: true }) as string[]).map((file) => path.join('src', part, file)))
    .filter((file) => file.endsWith('.json') || (file.endsWith('.ts') && !file.endsWith('.test.ts')));
  buildSync({ entryPoints: files, outdir: path.join(folder, 'app/dist-electron'), outbase: 'src', platform: 'node', format: 'cjs', target: 'node22', loader: { '.json': 'copy' }, logLevel: 'error' });
  fs.writeFileSync(path.join(folder, 'app/package.json'), JSON.stringify({ version }));
  for (const part of ['src', 'resources', 'node_modules']) fs.symlinkSync(path.resolve(part), path.join(folder, 'app', part));
  fs.symlinkSync(process.execPath, path.join(folder, 'node'));
  return { folder, relay: path.join(folder, 'app/dist-electron/host/server/relay.js'), remove: () => fs.rmSync(folder, { recursive: true, force: true }) };
}
