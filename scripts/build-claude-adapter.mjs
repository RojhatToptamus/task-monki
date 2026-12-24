import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

/**
 * Bundles `claude-agent-acp` with the open source packages it uses into one file that ships with the
 * app, and writes their licenses beside it. The Agent SDK has its maker's own terms: it stays outside
 * the bundle, and the app downloads it (`src/core/agent/acp/claude-agent-acp-loader.mjs`).
 */
const SDK = '@anthropic-ai/claude-agent-sdk';
// esbuild names its files with `/` on every system.
const OUTPUT = 'dist-electron/claude-agent-acp.mjs';
const LICENSES = path.join('dist-electron', 'claude-agent-acp-licenses.txt');
const REDISTRIBUTABLE = new Set(['Apache-2.0', 'BSD-3-Clause', 'MIT']);

const { metafile } = await build({
  entryPoints: ['node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js'],
  outfile: OUTPUT,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: [SDK],
  legalComments: 'none',
  metafile: true,
  logLevel: 'info'
});

const imported = metafile.outputs[OUTPUT].imports.filter((entry) => entry.external && !entry.path.startsWith('node:')).map((entry) => entry.path);
if (imported.some((name) => name !== SDK)) throw new Error(`The adapter's bundle leaves out ${[...new Set(imported)].join(', ')}.`);

const packages = [...new Set(Object.keys(metafile.inputs).map((file) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(file)[1]))].sort();
const texts = await Promise.all(packages.map(async (folder) => {
  const { name, version, license } = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8'));
  if (!REDISTRIBUTABLE.has(license)) throw new Error(`${name} has the license ${license}, which the bundle does not cover.`);
  return `${name} ${version} (${license})\n\n${(await fs.readFile(path.join(folder, 'LICENSE'), 'utf8')).trim()}\n`;
}));
await fs.writeFile(LICENSES, texts.join(`\n${'-'.repeat(80)}\n\n`));
