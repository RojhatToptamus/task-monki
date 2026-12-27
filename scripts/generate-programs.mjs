import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';

/**
 * Writes `src/core/programs/programs.json`: the programs the app downloads when a person asks for
 * them, each with its address, hash and sizes for every system. Codex, the Agent SDK and Claude Code
 * have the version of `package-lock.json`, the others the newest that their maker has today.
 * `ProgramDownloads.test.ts` fails while the list and the lock differ.
 *
 * With `--check` it writes nothing: it says which program is behind its maker's newest version, and
 * ends with 1 where one is.
 */
const OUTPUT = 'src/core/programs/programs.json';
const REGISTRY = 'https://registry.npmjs.org/';
const SDK = '@anthropic-ai/claude-agent-sdk';
const CODEX_TARGETS = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc'
};
const exe = (system) => (system.startsWith('win32') ? '.exe' : '');

const GROK_FEED = 'https://x.ai/cli/unified/';
const GROK_SYSTEMS = {
  'darwin-arm64': 'macos-aarch64',
  'darwin-x64': 'macos-x86_64',
  'linux-arm64': 'linux-aarch64',
  'linux-x64': 'linux-x86_64',
  'win32-arm64': 'windows-aarch64.exe',
  'win32-x64': 'windows-x86_64.exe'
};
// For each system: the newest version, its address and its SHA-512.
const ANTIGRAVITY_FEED = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
const CHROME_FEED = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json';

const current = JSON.parse(await fs.readFile(OUTPUT, 'utf8').catch(() => '{}'));
const lock = JSON.parse(await fs.readFile('package-lock.json', 'utf8')).packages;
const lockedVersion = (name) => lock[`node_modules/${name}`].version;
const json = async (url) => (await fetch(url)).json();
const text = async (url) => (await (await fetch(url)).text()).trim();
const newest = (name, tag = 'latest') => json(`${REGISTRY}${name}/${tag}`);
const antigravity = (system) => json(`${ANTIGRAVITY_FEED}${system.replace('win32', 'windows').replace('-x64', '-amd64').replace('-', '_')}.json`);

const openCodeName = (system) => `@opencode/cli-${system.replace('win32', 'windows')}`;
const versions = {
  opencode: (await newest(openCodeName('darwin-arm64'))).version,
  grok: await text(`${GROK_FEED}latest`),
  antigravity: (await antigravity('darwin-arm64')).version,
  'agent-browser': (await newest('agent-browser')).version,
  chrome: (await json(CHROME_FEED)).channels.Stable.version
};
const NODE = 'https://nodejs.org/dist/';
/** The Node of a person's own server: the newest of the version that Electron has, so the host runs on the same one on both. */
const NODE_MAJOR = 'v24.';
versions.node = (await json(`${NODE}index.json`)).find(({ version }) => version.startsWith(NODE_MAJOR)).version.slice(1);
// An own Claude Code that updates itself reaches its maker's stable channel, whichever channel it follows.
const claudeCodeStable = (await newest('@anthropic-ai/claude-code', 'stable')).version;

if (process.argv.includes('--check')) {
  const programs = [
    ...await Promise.all(['@openai/codex', '@agentclientprotocol/claude-agent-acp', SDK].map(async (name) => [name, lockedVersion(name), (await newest(name)).version])),
    ['Claude Code, stable', current['claude-code'].oldest, claudeCodeStable],
    // A server's Node has an entry for each processor, and one version.
    ...Object.entries(versions).map(([name, version]) => [name, (current[name] ?? current[`${name}-linux-x64`]).version, version])
  ];
  for (const [name, version, latest] of programs) console.log(version === latest ? `${name} ${version}` : `${name} ${version} is behind ${latest}`);
  process.exit(programs.some(([, version, latest]) => version !== latest) ? 1 : 0);
}

/** A package of the lock, unpacked with `entry` as the file the app runs or loads. */
async function locked(name, entry) {
  const { resolved, integrity } = lock[`node_modules/${name}`];
  if (!resolved.startsWith(REGISTRY)) throw new Error(`${name} does not come from ${REGISTRY}.`);
  return { url: resolved, integrity, ...(await sizes(resolved)), entry };
}

/** A package of the registry that is no dependency, with the hash the registry has. */
async function published(name, version, entry) {
  const { dist } = await newest(name, version);
  return { url: dist.tarball, integrity: dist.integrity, size: await sizeOf(dist.tarball), unpackedSize: dist.unpackedSize, entry };
}

/** Grok's file for one system, compressed. Its maker publishes the hash of the plain file, which this one must unpack to. */
async function grok(system) {
  const plain = `${GROK_FEED}agent-host-${versions.grok}-${GROK_SYSTEMS[system]}`;
  const url = `${plain}.zst`;
  const known = current.grok?.files[system];
  if (known?.url === url) return known;
  const [published] = (await text(`${plain}.sha256`)).split(/\s+/u);
  const archive = createHash('sha512');
  const program = createHash('sha256');
  let size = 0;
  let unpackedSize = 0;
  const compressed = Readable.fromWeb((await fetch(url)).body).on('data', (chunk) => {
    archive.update(chunk);
    size += chunk.length;
  });
  for await (const chunk of compressed.pipe(createZstdDecompress())) {
    program.update(chunk);
    unpackedSize += chunk.length;
  }
  if (program.digest('hex') !== published) throw new Error(`${url} does not unpack to the file whose hash its maker published.`);
  return { url, integrity: `sha512-${archive.digest('base64')}`, size, unpackedSize, entry: `grok${exe(system)}` };
}

async function sizes(url) {
  const [, name, file] = /^https:\/\/registry\.npmjs\.org\/(.+)\/-\/(.+)\.tgz$/u.exec(url);
  const version = file.slice(name.split('/').pop().length + 1);
  const { dist } = await newest(name, version);
  if (dist.tarball !== url) throw new Error(`The registry names another address for ${url}.`);
  return { size: await sizeOf(url), unpackedSize: dist.unpackedSize };
}

async function sizeOf(url) {
  const response = await fetch(url, { headers: { range: 'bytes=0-0' } });
  await response.body?.cancel();
  const size = Number(/\/(\d+)$/u.exec(response.headers.get('content-range') ?? '')?.[1]);
  if (!size) throw new Error(`${url} did not say its size.`);
  return size;
}

/** What a `.tar.gz` unpacks to: gzip keeps it in the last four bytes. */
async function tarSizeOf(url) {
  const response = await fetch(url, { headers: { range: 'bytes=-4' } });
  return Buffer.from(await response.arrayBuffer()).readUInt32LE();
}

/** Chrome for one Mac. Its maker publishes no hash, so the file is read once for each new version. */
async function chrome(system) {
  const arch = system.slice('darwin-'.length);
  const url = `https://storage.googleapis.com/chrome-for-testing-public/${versions.chrome}/mac-${arch}/chrome-mac-${arch}.zip`;
  const known = current.chrome?.files[system];
  if (known?.url === url) return known;
  const archive = Buffer.from(await (await fetch(url)).arrayBuffer());
  // The zip's directory, whose place its last record names, has the size of each file.
  const end = archive.lastIndexOf('PK\u0005\u0006');
  let unpackedSize = 0;
  for (let at = archive.readUInt32LE(end + 16), left = archive.readUInt16LE(end + 10); left > 0; left -= 1) {
    unpackedSize += archive.readUInt32LE(at + 24);
    at += 46 + archive.readUInt16LE(at + 28) + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return {
    url, integrity: `sha256-${createHash('sha256').update(archive).digest('base64')}`, size: archive.length, unpackedSize,
    entry: 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
  };
}

async function forSystems(systems, describe) {
  return Object.fromEntries(await Promise.all(systems.map(async (system) => [system, await describe(system)])));
}

/** What a server needs besides the app's own files, for its processor, whichever system the app runs on. */
async function serverPrograms(arch) {
  const name = `node-v${versions.node}-linux-${arch}`;
  const url = `${NODE}v${versions.node}/${name}.tar.gz`;
  const [, hash] = new RegExp(`^([0-9a-f]{64})  ${name}\\.tar\\.gz$`, 'mu').exec(await text(`${NODE}v${versions.node}/SHASUMS256.txt`));
  return {
    [`node-linux-${arch}`]: {
      version: versions.node,
      files: { any: { url, integrity: `sha256-${Buffer.from(hash, 'hex').toString('base64')}`, size: await sizeOf(url), unpackedSize: await tarSizeOf(url), entry: 'bin/node' } }
    },
    [`koffi-linux-${arch}`]: { version: lockedVersion(`@koromix/koffi-linux-${arch}`), files: { any: await locked(`@koromix/koffi-linux-${arch}`, 'package.json') } }
  };
}

const systems = Object.keys(CODEX_TARGETS);
const macs = ['darwin-arm64', 'darwin-x64'];
const programs = {
  codex: {
    version: lockedVersion('@openai/codex'),
    files: await forSystems(systems, (system) => locked(`@openai/codex-${system}`, `vendor/${CODEX_TARGETS[system]}/bin/codex${exe(system)}`))
  },
  'claude-agent-sdk': { version: lockedVersion(SDK), files: { any: await locked(SDK, 'sdk.mjs') } },
  // `oldest`: the oldest of the person's own that runs.
  'claude-code': {
    version: lockedVersion(SDK),
    oldest: claudeCodeStable,
    files: await forSystems(systems, (system) => locked(`${SDK}-${system}`, `claude${exe(system)}`))
  },
  opencode: { version: versions.opencode, files: await forSystems(systems, (system) => published(openCodeName(system), versions.opencode, `bin/opencode${exe(system)}`)) },
  grok: { version: versions.grok, files: await forSystems(systems, grok) },
  antigravity: {
    version: versions.antigravity,
    files: await forSystems(systems, async (system) => {
      const { url, sha512 } = await antigravity(system);
      return {
        url, integrity: `sha512-${Buffer.from(sha512, 'hex').toString('base64')}`, size: await sizeOf(url),
        ...(system.startsWith('win32') ? { unpackedSize: 0, entry: 'agy.exe' } : { unpackedSize: await tarSizeOf(url), entry: 'antigravity', flat: true })
      };
    })
  },
  // Design's browser runs on macOS alone.
  'agent-browser': {
    version: versions['agent-browser'],
    files: await forSystems(macs, (system) => published(`@agent-browser/cli-${system}`, versions['agent-browser'], 'bin/agent-browser'))
  },
  chrome: { version: versions.chrome, files: await forSystems(macs, chrome) },
  ...await serverPrograms('x64'),
  ...await serverPrograms('arm64')
};
await fs.writeFile(OUTPUT, `${JSON.stringify(programs, null, 2)}\n`);
