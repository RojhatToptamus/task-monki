import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertProviderRuntimes } from './provider-runtimes-check.mjs';

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

const PINS = { codex: '0.141.0', adapter: '0.109.0' };
const CLAUDE_CODE = 'node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64';

async function write(file, mode = 0o644) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '', { mode });
}

/** An app's resources as the prepare script and electron-builder lay them out. */
async function resources({ skip } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-provider-runtimes-'));
  roots.push(root);
  const runtimes = path.join(root, 'provider-runtimes');
  await write(path.join(runtimes, 'runtime-manifest.json'));
  await fs.writeFile(path.join(runtimes, 'runtime-manifest.json'), JSON.stringify({
    schemaVersion: 1, architecture: 'arm64', codex: { runtimeVersion: '0.141.0' },
    claudeAgentAcp: { version: '0.109.0' }, claudeCode: { path: CLAUDE_CODE }
  }));
  const files = {
    codex: [path.join(runtimes, 'codex', 'bin', 'codex'), 0o755],
    adapter: [path.join(runtimes, 'claude-agent-acp', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'), 0o644],
    claude: [path.join(runtimes, 'claude-agent-acp', ...CLAUDE_CODE.split('/'), 'claude'), 0o755],
    loader: [path.join(root, 'claude-agent-acp-loader.mjs'), 0o644]
  };
  for (const [name, [file, mode]] of Object.entries(files)) if (name !== skip) await write(file, mode);
  return root;
}

describe('the packaged provider runtimes', () => {
  it('accepts a release that holds the pinned runtimes and the loader, running none of them', async () => {
    await expect(assertProviderRuntimes(await resources(), { architecture: 'arm64', pins: PINS })).resolves.toBeUndefined();
  });

  it('refuses a release without them, with another architecture\'s, or with other versions', async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-provider-runtimes-'));
    roots.push(empty);
    await expect(assertProviderRuntimes(empty, { architecture: 'arm64', pins: PINS })).rejects.toThrow('The provider runtimes are missing');
    await expect(assertProviderRuntimes(await resources(), { architecture: 'x64', pins: PINS })).rejects.toThrow('not the x64 ones');
    await expect(assertProviderRuntimes(await resources(), { architecture: 'arm64', pins: { ...PINS, codex: '0.160.0' } }))
      .rejects.toThrow('not Codex 0.160.0');
    for (const [skip, name] of [['codex', 'Codex'], ['adapter', 'claude-agent-acp'], ['claude', 'Claude Code'], ['loader', 'The claude-agent-acp loader']]) {
      await expect(assertProviderRuntimes(await resources({ skip }), { architecture: 'arm64', pins: PINS })).rejects.toThrow(`${name} is missing`);
    }
  });
});
