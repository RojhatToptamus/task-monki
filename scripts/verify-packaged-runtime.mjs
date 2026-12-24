import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { listPackage } from '@electron/asar';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 30_000;
const REQUIRED_APPLICATION_ENTRIES = [
  ['dist-electron/electron/main.js', 'Electron main entry point'],
  ['dist-electron/electron/preload.js', 'Electron preload entry point'],
  ['dist-electron/host/desktop/main.js', 'This computer\'s host entry point'],
  ['dist-electron/core/app/TaskManagerService.js', 'core application entry point'],
  ['dist-electron/core/programs/programs.json', 'list of downloads'],
  ['dist-electron/shared/contracts.js', 'shared contracts'],
  ['dist-renderer/index.html', 'renderer entry point'],
  ['package.json', 'package manifest']
];
const REQUIRED_RESOURCE_FILES = [
  'claude-agent-acp.mjs',
  'claude-agent-acp-loader.mjs',
  'client-tool-mcp-server.mjs',
  'design-skills/accessibility-review/SKILL.md',
  'design-skills/aesthetic-direction/SKILL.md',
  'design-skills/browser-verification/SKILL.md',
  'design-skills/design-system-inspection/SKILL.md',
  'design-skills/discovery-questions/SKILL.md',
  'design-skills/final-polish/SKILL.md',
  'design-skills/generic-design-review/SKILL.md',
  'design-skills/hierarchy-rhythm-review/SKILL.md',
  'design-skills/interaction-states-review/SKILL.md',
  'design-skills/prototype/SKILL.md',
  'design-skills/variations/SKILL.md',
  'design-skills/wireframe/SKILL.md',
  'legal/THIRD_PARTY_NOTICES.md',
  'legal/third-party/claude-agent-acp-licenses.txt',
  'legal/third-party/Claude-Design-System-MIT.txt',
  'legal/third-party/Instrument-Sans-OFL-1.1.txt',
  'legal/third-party/Geist-Mono-OFL-1.1.txt',
  'legal/electron/LICENSE',
  'legal/electron/LICENSES.chromium.html'
];
const PROBE_SOURCE = [
  "const sqlite = require('node:sqlite');",
  "const database = new sqlite.DatabaseSync(':memory:', { defensive: true });",
  "database.exec('CREATE TABLE persistence_probe (value TEXT) STRICT;');",
  'database.close();',
  'process.stdout.write(JSON.stringify({',
  'electron: process.versions.electron,',
  'platform: process.platform,',
  'arch: process.arch,',
  "sqlite: typeof sqlite.backup === 'function' ? 'ready' : 'missing'",
  '}))'
].join('');

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const releaseDir = path.resolve(options.releaseDir ?? 'release');
  const electronPackage = JSON.parse(
    await fs.readFile(path.resolve('node_modules/electron/package.json'), 'utf8')
  );
  if (typeof electronPackage.version !== 'string') {
    throw new Error('Could not determine the installed Electron version.');
  }

  const result = await verifyPackagedRuntime({
    platform: process.platform,
    arch: process.arch,
    releaseDir,
    expectedElectronVersion: electronPackage.version
  });
  console.log(
    `Verified packaged Electron ${result.electron} runtime on ${result.platform}/${result.arch}.`
  );
}

export async function verifyPackagedRuntime({
  platform,
  arch,
  releaseDir,
  expectedElectronVersion
}) {
  if (typeof expectedElectronVersion !== 'string' || expectedElectronVersion.length === 0) {
    throw new Error('Packaged runtime verification requires an Electron version.');
  }

  const executable = resolvePackagedRuntime({ platform, arch, releaseDir });
  const stat = await fs.stat(executable);
  if (!stat.isFile()) {
    throw new Error(`Packaged runtime is not a file: ${executable}`);
  }
  const archive = resolvePackagedArchive({ platform, arch, releaseDir });
  assertPackagedApplicationEntries(listPackage(archive));
  await assertPackagedResources(path.dirname(archive));

  const { stdout } = await execFileAsync(executable, ['-e', PROBE_SOURCE], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1'
    },
    timeout: PROBE_TIMEOUT_MS,
    windowsHide: true
  });
  const result = parseProbeResult(stdout, executable);
  if (result.electron !== expectedElectronVersion) {
    throw new Error(
      `Packaged runtime reports Electron ${result.electron}; expected ${expectedElectronVersion}.`
    );
  }
  if (result.platform !== platform || result.arch !== arch) {
    throw new Error(
      `Packaged runtime reports ${result.platform}/${result.arch}; expected ${platform}/${arch}.`
    );
  }
  if (result.sqlite !== 'ready') {
    throw new Error('Packaged runtime does not provide the required node:sqlite API.');
  }
  return result;
}

export function resolvePackagedRuntime({ platform, arch, releaseDir }) {
  if (platform === 'darwin' && arch === 'x64') {
    return path.join(
      releaseDir,
      'mac',
      'Task Monki.app',
      'Contents',
      'MacOS',
      'Task Monki'
    );
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return path.join(
      releaseDir,
      'mac-arm64',
      'Task Monki.app',
      'Contents',
      'MacOS',
      'Task Monki'
    );
  }
  if (platform === 'win32' && arch === 'x64') {
    return path.join(releaseDir, 'win-unpacked', 'Task Monki.exe');
  }
  if (platform === 'linux' && arch === 'x64') {
    return path.join(releaseDir, 'linux-unpacked', 'task-monki');
  }
  throw new Error(`Unsupported packaged runtime platform: ${platform}/${arch}`);
}

export function resolvePackagedArchive({ platform, arch, releaseDir }) {
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64')) {
    const directory = arch === 'arm64' ? 'mac-arm64' : 'mac';
    return path.join(
      releaseDir,
      directory,
      'Task Monki.app',
      'Contents',
      'Resources',
      'app.asar'
    );
  }
  if (platform === 'win32' && arch === 'x64') {
    return path.join(releaseDir, 'win-unpacked', 'resources', 'app.asar');
  }
  if (platform === 'linux' && arch === 'x64') {
    return path.join(releaseDir, 'linux-unpacked', 'resources', 'app.asar');
  }
  throw new Error(`Unsupported packaged archive platform: ${platform}/${arch}`);
}

export function assertPackagedApplicationEntries(entries) {
  const normalized = entries.map((entry) =>
    entry.replaceAll('\\', '/').replace(/^\/+/, '')
  );
  for (const [entry, description] of REQUIRED_APPLICATION_ENTRIES) {
    if (!normalized.includes(entry)) {
      throw new Error(`Packaged application is missing its ${description}: ${entry}`);
    }
  }
  const forbidden = normalized.find(
    (entry) =>
      entry === 'dist-tools' ||
      entry.startsWith('dist-tools/') ||
      entry === 'dist-electron/dev' ||
      entry.startsWith('dist-electron/dev/') ||
      entry === 'src/dev' ||
      entry.startsWith('src/dev/')
  );
  if (forbidden) {
    throw new Error(`Packaged application contains development-only content: ${forbidden}`);
  }
}

export async function assertPackagedResources(resourceDirectory) {
  for (const relativePath of REQUIRED_RESOURCE_FILES) {
    const filePath = path.join(resourceDirectory, relativePath);
    let stat;
    try {
      stat = await fs.lstat(filePath);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        throw new Error(`Packaged resource is invalid: ${relativePath}`, {
          cause: error
        });
      }
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0) {
      throw new Error(`Packaged resource is invalid: ${relativePath}`);
    }
  }
}

function parseProbeResult(stdout, executable) {
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw new Error(
      `${path.basename(executable)} returned an invalid runtime probe: ${stdout.trim()}`
    );
  }
  if (
    !result ||
    typeof result.electron !== 'string' ||
    typeof result.platform !== 'string' ||
    typeof result.arch !== 'string' ||
    typeof result.sqlite !== 'string'
  ) {
    throw new Error(`${path.basename(executable)} returned an incomplete runtime probe.`);
  }
  return result;
}

function parseOptions(args) {
  const options = {};
  for (const argument of args) {
    const [name, value] = argument.split('=', 2);
    if (!value) throw new Error(`Invalid packaged runtime option: ${argument}`);
    if (name === '--release-dir') options.releaseDir = value;
    else throw new Error(`Unknown packaged runtime option: ${name}`);
  }
  return options;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
