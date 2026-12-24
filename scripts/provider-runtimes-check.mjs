import fs from 'node:fs/promises';
import path from 'node:path';

const CODEX = '@openai/codex';
const ADAPTER = '@agentclientprotocol/claude-agent-acp';

/**
 * Checks a packaged app's bundled provider runtimes without running any of them: the
 * manifest the prepare script wrote names the versions package.json pins for this architecture,
 * and Codex, the adapter's entry, Claude Code and the loader are where the app looks for them.
 * `resources` is the app's `Contents/Resources`.
 */
export async function assertProviderRuntimes(resources, { architecture, pins }) {
  const root = path.join(resources, 'provider-runtimes');
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(root, 'runtime-manifest.json'), 'utf8'));
  } catch {
    throw new Error('The provider runtimes are missing from the application.');
  }
  if (manifest.schemaVersion !== 1 || manifest.architecture !== architecture) {
    throw new Error(`The provider runtimes are not the ${architecture} ones.`);
  }
  if (manifest.codex?.runtimeVersion !== pins.codex || manifest.claudeAgentAcp?.version !== pins.adapter) {
    throw new Error(`The provider runtimes are not Codex ${pins.codex} and claude-agent-acp ${pins.adapter}.`);
  }
  const claudeCodePath = typeof manifest.claudeCode?.path === 'string' ? manifest.claudeCode.path : '';
  if (!/^node_modules\/@anthropic-ai\/claude-agent-sdk-darwin-(?:arm64|x64)$/u.test(claudeCodePath)) {
    throw new Error('The provider runtimes name no Claude Code package.');
  }
  await assertFile(path.join(root, 'codex', 'bin', 'codex'), 'Codex', true);
  await assertFile(path.join(root, 'claude-agent-acp', 'node_modules', ...ADAPTER.split('/'), 'dist', 'index.js'), 'claude-agent-acp', false);
  await assertFile(path.join(root, 'claude-agent-acp', ...claudeCodePath.split('/'), 'claude'), 'Claude Code', true);
  await assertFile(path.join(resources, 'claude-agent-acp-loader.mjs'), 'The claude-agent-acp loader', false);
}

/** The exact versions package.json pins as development dependencies. */
export async function pinnedProviderVersions(packageJsonPath) {
  const manifest = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));
  return { codex: manifest.devDependencies?.[CODEX], adapter: manifest.devDependencies?.[ADAPTER] };
}

async function assertFile(file, name, executable) {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    throw new Error(`${name} is missing from the application.`);
  }
  // Windows files have no executable bit.
  if (!stat.isFile() || (executable && process.platform !== 'win32' && (stat.mode & 0o111) === 0)) {
    throw new Error(`${name} in the application is not ${executable ? 'an executable file' : 'a file'}.`);
  }
}
