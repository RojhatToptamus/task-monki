import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { createIgnore, expectedEntitlementKeys, isJitCode, signingOptionsForFile, releaseArchitectures } = require('./trusted-mac-sign.cjs');

const app = path.join('/tmp', 'Task Monki.app');
const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'trusted-mac-sign-test-'));

afterAll(() => fs.rmSync(testDirectory, { recursive: true, force: true }));

describe('trusted macOS entitlement policy', () => {
  it.each([
    app,
    path.join(app, 'Contents', 'MacOS', 'Task Monki'),
    helper('Task Monki Helper'),
    helper('Task Monki Helper (GPU)'),
    helper('Task Monki Helper (Renderer)'),
    chromeHelper('Google Chrome for Testing Helper (GPU)'),
    chromeHelper('Google Chrome for Testing Helper (Renderer)')
  ])('grants JIT only to a known JIT process: %s', (filePath) => {
    expect(isJitCode(filePath)).toBe(true);
    expect(path.basename(signingOptionsForFile(filePath).entitlements)).toBe(
      'entitlements.mac.jit.plist'
    );
  });

  it.each([
    helper('Task Monki Helper (Plugin)'),
    chromeHelper('Google Chrome for Testing Helper'),
    path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework'),
    path.join(app, 'Contents', 'Resources', 'design-browser-runtime', 'agent-browser'),
    path.join(app, 'Contents', 'Resources', 'unknown-tool'),
    providerRuntime('codex', 'codex-path', 'rg'),
    providerRuntime('codex', 'codex-resources', 'zsh', 'bin', 'zsh'),
    // A file named like a provider runtime outside the app's provider runtimes gets nothing.
    path.join(app, 'Contents', 'Resources', 'codex', 'bin', 'codex'),
    path.join('/tmp', 'provider-runtimes', 'codex', 'bin', 'codex')
  ])('grants no exception to other code: %s', (filePath) => {
    expect(isJitCode(filePath)).toBe(false);
    expect(path.basename(signingOptionsForFile(filePath).entitlements)).toBe(
      'entitlements.mac.none.plist'
    );
  });

  it('signs the bundled provider runtimes with what their runtimes need under the hardened runtime', () => {
    const codex = providerRuntime('codex', 'bin', 'codex');
    expect(path.basename(signingOptionsForFile(codex).entitlements)).toBe('entitlements.mac.jit.plist');
    expect(expectedEntitlementKeys(codex)).toEqual(['com.apple.security.cs.allow-jit']);
    for (const architecture of ['arm64', 'x64']) {
      const claude = providerRuntime('claude-agent-acp', 'node_modules', '@anthropic-ai', `claude-agent-sdk-darwin-${architecture}`, 'claude');
      expect(signingOptionsForFile(claude)).toEqual({ entitlements: expect.stringMatching(/entitlements\.mac\.bun\.plist$/u), hardenedRuntime: true });
      expect(expectedEntitlementKeys(claude)).toEqual([
        'com.apple.security.cs.allow-jit',
        'com.apple.security.cs.allow-unsigned-executable-memory',
        'com.apple.security.cs.disable-library-validation'
      ]);
    }
    expect(expectedEntitlementKeys(helper('Task Monki Helper'))).toEqual(['com.apple.security.cs.allow-jit']);
    expect(expectedEntitlementKeys(providerRuntime('codex', 'codex-path', 'rg'))).toEqual([]);
  });

  it('keeps each entitlements file to the keys the release check expects', () => {
    for (const [name, keys] of [
      ['entitlements.mac.jit.plist', ['com.apple.security.cs.allow-jit']],
      ['entitlements.mac.none.plist', []],
      ['entitlements.mac.bun.plist', [
        'com.apple.security.cs.allow-jit',
        'com.apple.security.cs.allow-unsigned-executable-memory',
        'com.apple.security.cs.disable-library-validation'
      ]]
    ]) {
      const plist = fs.readFileSync(path.join(import.meta.dirname, '..', 'build', name), 'utf8');
      expect([...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/gu)].map((match) => match[1]).sort()).toEqual(keys);
    }
  });

  it('sends only Mach-O files and bundle directories to codesign', () => {
    const machO = path.join(testDirectory, 'native-code');
    const data = path.join(testDirectory, 'Assets.car');
    const bundle = path.join(testDirectory, 'Nested.app');
    fs.writeFileSync(machO, Buffer.from([0xfe, 0xed, 0xfa, 0xcf]));
    fs.writeFileSync(data, Buffer.from('binary resource'));
    fs.mkdirSync(bundle);

    const ignore = createIgnore();
    expect(ignore(machO)).toBe(false);
    expect(ignore(data)).toBe(true);
    expect(ignore(bundle)).toBe(false);
  });
});

function helper(name) {
  return path.join(app, 'Contents', 'Frameworks', `${name}.app`);
}

function providerRuntime(...parts) {
  return path.join(app, 'Contents', 'Resources', 'provider-runtimes', ...parts);
}

function chromeHelper(name) {
  return path.join(
    app,
    'Contents',
    'Resources',
    'design-browser-runtime',
    'chrome',
    'Google Chrome for Testing.app',
    'Contents',
    'Frameworks',
    `${name}.app`
  );
}

describe.skipIf(process.platform !== 'darwin')('trusted macOS architecture policy', () => {
  it('accepts native and universal dependencies but rejects Intel-only code', async () => {
    const universal = path.join(path.dirname(require.resolve('previewhost')), 'native', 'keychain');
    const arm = path.join(testDirectory, 'keychain-arm64');
    const intel = path.join(testDirectory, 'keychain-x86_64');
    execFileSync('lipo', [universal, '-thin', 'arm64', '-output', arm]);
    execFileSync('lipo', [universal, '-thin', 'x86_64', '-output', intel]);

    expect(await releaseArchitectures(universal)).toEqual(expect.arrayContaining(['x86_64', 'arm64']));
    expect(await releaseArchitectures(arm)).toEqual(['arm64']);
    await expect(releaseArchitectures(intel)).rejects.toThrow('has no arm64 slice');
  }, 20_000);
});
