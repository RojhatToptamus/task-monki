import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledProviderExecutables } from './bundledRuntimes';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-bundled-runtimes-'));
  roots.push(root);
  return root;
}

function touch(...parts: string[]): string {
  const file = path.join(...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  return file;
}

const ADAPTER = ['node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'];
const CODEX_TARGET = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' }[process.arch as 'arm64' | 'x64'];
/** Development resolves Codex only where the desktop ships: macOS on arm64 or x64. */
const codexBundled = process.platform === 'darwin' && Boolean(CODEX_TARGET);

describe('bundled provider executables', () => {
  it('reads a packaged app\'s runtimes from its resources, never from the app root', () => {
    const resources = tempRoot();
    const appRoot = tempRoot();
    // Development's copies exist too: a packaged app must not pick them up.
    touch(appRoot, ...ADAPTER);
    touch(appRoot, 'src', 'core', 'agent', 'acp', 'claude-agent-acp-loader.mjs');
    const codex = touch(resources, 'provider-runtimes', 'codex', 'bin', 'codex');
    const adapterEntry = touch(resources, 'provider-runtimes', 'claude-agent-acp', ...ADAPTER);
    // Beside the app's other launcher scripts, as conn/acp's `resolveClaudeAgentAcpLoaderPath` finds it.
    const loader = touch(resources, 'claude-agent-acp-loader.mjs');

    expect(bundledProviderExecutables({ resourcesPath: resources, appRoot })).toEqual({ codex, claudeAgentAcp: { loader, adapterEntry } });
  });

  it('reads development\'s runtimes from the pinned dependencies and the source tree\'s loader', () => {
    const appRoot = tempRoot();
    const adapterEntry = touch(appRoot, ...ADAPTER);
    const loader = touch(appRoot, 'src', 'core', 'agent', 'acp', 'claude-agent-acp-loader.mjs');
    const codex = codexBundled
      ? touch(appRoot, 'node_modules', '@openai', `codex-darwin-${process.arch}`, 'vendor', CODEX_TARGET!, 'bin', 'codex')
      : undefined;

    expect(bundledProviderExecutables({ appRoot })).toEqual({ ...(codex ? { codex } : {}), claudeAgentAcp: { loader, adapterEntry } });
  });

  it('returns only what exists: no adapter without its loader, and nothing from an empty install', () => {
    const appRoot = tempRoot();
    expect(bundledProviderExecutables({ appRoot })).toEqual({});
    expect(bundledProviderExecutables({ resourcesPath: tempRoot(), appRoot })).toEqual({});

    // The adapter without the loader would run with ELECTRON_RUN_AS_NODE in its commands' environment.
    touch(appRoot, ...ADAPTER);
    expect(bundledProviderExecutables({ appRoot }).claudeAgentAcp).toBeUndefined();

    // Another architecture's Codex is not this Mac's.
    const other = process.arch === 'arm64' ? 'x64' : 'arm64';
    touch(appRoot, 'node_modules', '@openai', `codex-darwin-${other}`, 'vendor', other === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin', 'bin', 'codex');
    expect(bundledProviderExecutables({ appRoot }).codex).toBeUndefined();
  });
});
