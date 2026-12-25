import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Provider CLIs a developer machine may have installed. Tests use fake provider
 * executables only, so the Vitest setup hides these from every test.
 */
export const PROVIDER_CLI_NAMES = [
  'codex',
  'claude',
  'claude-agent-acp',
  'opencode',
  'grok',
  'gemini',
  'agy',
  'kimi'
] as const;

const ISOLATED_HOME_PREFIX = 'task-monki-test-home-';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The run's PATH without the machine's provider CLIs. */
    providerFreePath: string;
    /** Task Monki's provider executable overrides, which name a CLI directly. */
    providerExecutableEnvironmentKeys: string[];
  }
}

/**
 * `pathValue` with every directory that holds a provider CLI replaced by a
 * directory of links to its other entries. Resolvers that scan all of PATH,
 * such as Codex discovery, then cannot reach an installed CLI, while the
 * directory's other tools stay available in the same order. Windows cannot
 * link without privileges, so there such a directory is left out instead.
 */
export function providerFreePath(pathValue: string, shadowRoot: string): string {
  const replacements = new Map<string, string | undefined>();
  const entries: string[] = [];
  for (const entry of pathValue.split(path.delimiter)) {
    if (!entry) continue;
    const resolved = path.resolve(entry);
    if (!replacements.has(resolved)) {
      replacements.set(resolved, withoutProviderClis(resolved, shadowRoot, replacements.size));
    }
    const replacement = replacements.get(resolved);
    if (replacement) entries.push(replacement === resolved ? entry : replacement);
  }
  return entries.join(path.delimiter);
}

export interface IsolatedHome {
  readonly directory: string;
  /** Runs of the home's stand-in Codex bundle since the last call, oldest first. */
  takeHits(): string[];
}

/**
 * An otherwise empty home whose editor-extension Codex bundle is a stand-in
 * that records its run and exits 1. Codex discovery left at its machine
 * defaults searches that bundle, and also the absolute `/Applications/Codex.app`
 * bundle that no environment can hide, so a test that does so must fail.
 * `cliFolders`: every provider CLI in the home's own CLI folders, which the
 * desktop puts first on its PATH (`buildDesktopCliPath`), is such a stand-in
 * too, so a provider CLI the app found rather than was named is recorded.
 */
export function createIsolatedHome(options: { cliFolders?: boolean } = {}): IsolatedHome {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), ISOLATED_HOME_PREFIX));
  const bundle = path.join(
    directory,
    '.vscode',
    'extensions',
    'openai.chatgpt-0.0.0-stand-in',
    'bin',
    'stand-in'
  );
  fs.writeFileSync(hitLog(directory), '');
  writeRecordingStandIn(directory, path.join(bundle, 'codex'));
  if (options.cliFolders) {
    for (const folder of [path.join(directory, '.local', 'bin'), path.join(directory, '.opencode', 'bin')]) {
      for (const name of PROVIDER_CLI_NAMES) writeRecordingStandIn(directory, path.join(folder, name));
    }
  }
  return isolatedHome(directory);
}

/** A stand-in at `file` that records its run in `home`'s log and exits 1. */
function writeRecordingStandIn(home: string, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s %s (cwd %s)\\n' "$0" "$*" "$PWD" >> ${shellQuote(hitLog(home))}\nexit 1\n`
  );
  fs.chmodSync(file, 0o755);
}

/** The isolated home at `directory`, if `directory` is one. */
export function isolatedHomeAt(directory: string): IsolatedHome | undefined {
  return path.basename(directory).startsWith(ISOLATED_HOME_PREFIX) &&
    fs.existsSync(hitLog(directory))
    ? isolatedHome(directory)
    : undefined;
}

export function failOnDefaultCodexDiscovery(home: IsolatedHome): void {
  const hits = home.takeHits();
  if (hits.length === 0) return;
  throw new Error(
    [
      'A test left Codex discovery at its machine defaults, which can run an installed Codex.',
      'Pass the resolver pathEntries, appBundleCandidates and extensionRoots, or inject a runtime resolver.',
      ...hits.map((hit) => `  ${hit}`)
    ].join('\n')
  );
}

function withoutProviderClis(
  entry: string,
  shadowRoot: string,
  index: number
): string | undefined {
  let names: string[];
  try {
    names = fs.readdirSync(entry);
  } catch {
    return entry;
  }
  if (!names.some(isProviderCliName)) return entry;
  if (process.platform === 'win32') return undefined;
  const shadow = path.join(shadowRoot, String(index));
  fs.mkdirSync(shadow, { recursive: true });
  for (const name of names) {
    if (!isProviderCliName(name)) fs.symlinkSync(path.join(entry, name), path.join(shadow, name));
  }
  return shadow;
}

function isProviderCliName(name: string): boolean {
  const command = process.platform === 'win32' ? path.parse(name).name.toLowerCase() : name;
  return (PROVIDER_CLI_NAMES as readonly string[]).includes(command);
}

function isolatedHome(directory: string): IsolatedHome {
  const log = hitLog(directory);
  return {
    directory,
    takeHits() {
      const hits = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
      if (hits.length > 0) fs.writeFileSync(log, '');
      return hits;
    }
  };
}

function hitLog(directory: string): string {
  return path.join(directory, 'stand-in-runs.log');
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/gu, `'\\''`)}'`;
}
