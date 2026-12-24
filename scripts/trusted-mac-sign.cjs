const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const JIT_ENTITLEMENTS = path.resolve(
  __dirname,
  '..',
  'build',
  'entitlements.mac.jit.plist'
);
const NO_ENTITLEMENTS = path.resolve(
  __dirname,
  '..',
  'build',
  'entitlements.mac.none.plist'
);
const BUN_ENTITLEMENTS = path.resolve(
  __dirname,
  '..',
  'build',
  'entitlements.mac.bun.plist'
);
const ALLOW_JIT = 'com.apple.security.cs.allow-jit';
// What each plist grants, which the release check expects of every code object signed with it.
const ENTITLEMENT_KEYS = new Map([
  [JIT_ENTITLEMENTS, [ALLOW_JIT]],
  [NO_ENTITLEMENTS, []],
  [
    BUN_ENTITLEMENTS,
    [
      ALLOW_JIT,
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation'
    ]
  ]
]);
const JIT_CODE_NAMES = new Set([
  'Task Monki',
  'Task Monki Helper',
  'Task Monki Helper (GPU)',
  'Task Monki Helper (Renderer)',
  'Google Chrome for Testing Helper (GPU)',
  'Google Chrome for Testing Helper (Renderer)'
]);
const MACH_O_MAGICS = new Set([
  0xfeedface,
  0xfeedfacf,
  0xcefaedfe,
  0xcffaedfe,
  0xcafebabe,
  0xbebafeca,
  0xcafebabf,
  0xbfbafeca
]);

async function trustedMacSign(configuration) {
  const appPath = configuration.app;
  if (!appPath || path.extname(appPath) !== '.app') {
    throw new Error('Trusted macOS signing requires an application bundle.');
  }
  if (configuration.platform !== 'darwin' || configuration.type !== 'distribution') {
    throw new Error('Trusted macOS signing requires direct distribution.');
  }
  if (!configuration.keychain) {
    throw new Error('Trusted macOS signing requires the temporary keychain.');
  }
  if (!/^[A-F0-9]{40}$/iu.test(configuration.identity ?? '')) {
    throw new Error('Trusted macOS signing requires a verified certificate hash.');
  }

  await removeDetachedCodeSignatureXattrs(appPath);

  const { signAsync } = require('@electron/osx-sign');
  await signAsync({
    ...configuration,
    platform: 'darwin',
    type: 'distribution',
    identityValidation: true,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    provisioningProfile: undefined,
    ignore: createIgnore(configuration.ignore),
    optionsForFile: signingOptionsForFile
  });

  await assertNoDetachedCodeSignatureXattrs(appPath);
}

function signingOptionsForFile(filePath) {
  return {
    entitlements: entitlementsForFile(filePath),
    hardenedRuntime: true
  };
}

function entitlementsForFile(filePath) {
  const provider = providerRuntimeCode(filePath);
  if (provider === 'claude') return BUN_ENTITLEMENTS;
  return isJitCode(filePath) || provider === 'codex' ? JIT_ENTITLEMENTS : NO_ENTITLEMENTS;
}

/** The entitlement keys a code object is signed with, sorted, as the release check reads them back. */
function expectedEntitlementKeys(filePath) {
  return [...ENTITLEMENT_KEYS.get(entitlementsForFile(filePath))].sort();
}

/**
 * The bundled provider runtimes, signed again under the hardened runtime with what their
 * publishers signed them with, less what Task Monki does not use: Codex compiles code at run time
 * (JIT), and Claude Code, a Bun executable, also writes code to unsigned memory and loads libraries
 * of other teams. Their publishers' microphone and Apple Events grants are not given. Codex's
 * ripgrep and zsh run with none, as they were published.
 */
function providerRuntimeCode(filePath) {
  const parts = filePath.split(path.sep);
  const at = parts.lastIndexOf('provider-runtimes');
  if (at < 1 || parts[at - 1] !== 'Resources') return undefined;
  const inside = parts.slice(at + 1).join('/');
  if (inside === 'codex/bin/codex') return 'codex';
  if (/^claude-agent-acp\/node_modules\/@anthropic-ai\/claude-agent-sdk-darwin-(?:arm64|x64)\/claude$/u.test(inside)) {
    return 'claude';
  }
  return undefined;
}

function isJitCode(filePath) {
  const extension = path.extname(filePath);
  const name = extension === '.app'
    ? path.basename(filePath, extension)
    : path.basename(filePath);
  return JIT_CODE_NAMES.has(name);
}

function createIgnore(existingIgnore) {
  return (filePath) =>
    matchesExistingIgnore(existingIgnore, filePath) ||
    shouldIgnoreNonMachOFile(filePath);
}

function matchesExistingIgnore(existingIgnore, filePath) {
  if (!existingIgnore) return false;
  const rules = Array.isArray(existingIgnore) ? existingIgnore : [existingIgnore];
  return rules.some((rule) =>
    typeof rule === 'function' ? rule(filePath) : filePath.match(rule)
  );
}

function shouldIgnoreNonMachOFile(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return false;

  const descriptor = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const bytesRead = fs.readSync(descriptor, header, 0, header.length, 0);
    return bytesRead !== header.length || !MACH_O_MAGICS.has(header.readUInt32BE(0));
  } finally {
    fs.closeSync(descriptor);
  }
}

async function assertNoDetachedCodeSignatureXattrs(appPath) {
  const { stdout } = await execFileAsync('xattr', ['-lr', appPath], {
    maxBuffer: 16 * 1024 * 1024
  });
  const entries = stdout
    .split('\n')
    .filter((line) => line.includes('com.apple.cs.Code'));
  if (entries.length > 0) {
    throw new Error(
      ['Unexpected detached code-signature attributes:', ...entries.slice(0, 20)].join('\n')
    );
  }
}

async function removeDetachedCodeSignatureXattrs(appPath) {
  for (const attribute of [
    'com.apple.cs.CodeDirectory',
    'com.apple.cs.CodeRequirements',
    'com.apple.cs.CodeSignature'
  ]) {
    await execFileAsync('xattr', ['-dr', attribute, appPath]);
  }
}

// An ARM64 release can include universal dependencies, but must run without Rosetta.
async function releaseArchitectures(filePath) {
  const { stdout } = await execFileAsync('lipo', ['-archs', filePath]);
  const architectures = stdout.trim().split(/\s+/u).filter(Boolean);
  if (!architectures.includes('arm64')) {
    throw new Error(`${filePath} has no arm64 slice: ${architectures.join(', ')}.`);
  }
  return architectures;
}

module.exports = trustedMacSign;
module.exports.createIgnore = createIgnore;
module.exports.isJitCode = isJitCode;
module.exports.signingOptionsForFile = signingOptionsForFile;
module.exports.expectedEntitlementKeys = expectedEntitlementKeys;
module.exports.releaseArchitectures = releaseArchitectures;
