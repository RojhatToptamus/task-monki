import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';

/**
 * Writes `src/core/programs/programs.json`: the programs the app downloads when a person asks for
 * them, each with its address, hash and sizes for every system. Codex, the Agent SDK and Claude Code
 * come from `package-lock.json`, and their sizes from the registry; the pins of the others are below.
 * Run it after one of them changes; `ProgramDownloads.test.ts` fails while the list and the lock differ.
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

// None of these is a dependency. OpenCode's packages and Grok's files are their makers' own.
const OPENCODE_VERSION = '1.19.6';
const GROK_VERSION = '2.0.25';
const GROK_FEED = 'https://x.ai/cli/unified/';
const GROK_SYSTEMS = {
  'darwin-arm64': 'macos-aarch64',
  'darwin-x64': 'macos-x86_64',
  'linux-arm64': 'linux-aarch64',
  'linux-x64': 'linux-x86_64',
  'win32-arm64': 'windows-aarch64.exe',
  'win32-x64': 'windows-x86_64.exe'
};
// Design's browser runs on macOS alone.
const AGENT_BROWSER = { version: '0.34.0', integrity: 'sha512-eR6Ey4I/DMs9zZ60b3ziV6pgLIgpxXWzggr3dfFbtskLmeXPJAgXCIIwVL4PihVYJqEUpvWgUKlZ2CIjY1u44g==' };
const CHROME = {
  version: '152.0.7977.54',
  unpackedSize: 372284714,
  sha256: {
    arm64: '0c8741d580076b3a8add518ddbb674183992d005cdee37a4875948c9f2748d2a',
    x64: '4a025d87c48da55bae94a907c0da052512a7fdaeda6bb6bbd78085836a7dafbd'
  }
};

const current = JSON.parse(await fs.readFile(OUTPUT, 'utf8').catch(() => '{}'));
const lock = JSON.parse(await fs.readFile('package-lock.json', 'utf8')).packages;

/** A package of the lock, unpacked with `entry` as the file the app runs or loads. */
async function locked(name, entry) {
  const { resolved, integrity } = lock[`node_modules/${name}`];
  if (!resolved.startsWith(REGISTRY)) throw new Error(`${name} does not come from ${REGISTRY}.`);
  return { url: resolved, integrity, ...(await sizes(resolved)), entry };
}

/** OpenCode's package for one system, with the hash the registry has. */
async function openCode(system) {
  const name = `opencode-${system.replace('win32', 'windows')}`;
  const { dist } = await (await fetch(`${REGISTRY}${name}/${OPENCODE_VERSION}`)).json();
  return { url: dist.tarball, integrity: dist.integrity, size: await sizeOf(dist.tarball), unpackedSize: dist.unpackedSize, entry: `bin/opencode${exe(system)}` };
}

/** Grok's file for one system, compressed. Its maker publishes the hash of the plain file, which this one must unpack to. */
async function grok(system) {
  const plain = `${GROK_FEED}agent-host-${GROK_VERSION}-${GROK_SYSTEMS[system]}`;
  const url = `${plain}.zst`;
  const known = current.grok?.files[system];
  if (known?.url === url) return known;
  const [published] = (await (await fetch(`${plain}.sha256`)).text()).trim().split(/\s+/u);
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
  const { dist } = await (await fetch(`${REGISTRY}${name}/${version}`)).json();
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

async function forSystems(systems, describe) {
  return Object.fromEntries(await Promise.all(systems.map(async (system) => [system, await describe(system)])));
}

const systems = Object.keys(CODEX_TARGETS);
const macs = ['darwin-arm64', 'darwin-x64'];
const agentBrowserUrl = `${REGISTRY}agent-browser/-/agent-browser-${AGENT_BROWSER.version}.tgz`;
const programs = {
  codex: {
    version: lock['node_modules/@openai/codex'].version,
    files: await forSystems(systems, (system) => locked(`@openai/codex-${system}`, `vendor/${CODEX_TARGETS[system]}/bin/codex${exe(system)}`))
  },
  'claude-agent-sdk': {
    version: lock[`node_modules/${SDK}`].version,
    files: { any: await locked(SDK, 'sdk.mjs') }
  },
  'claude-code': {
    version: lock[`node_modules/${SDK}`].version,
    files: await forSystems(systems, (system) => locked(`${SDK}-${system}`, `claude${exe(system)}`))
  },
  opencode: { version: OPENCODE_VERSION, files: await forSystems(systems, openCode) },
  grok: { version: GROK_VERSION, files: await forSystems(systems, grok) },
  'agent-browser': {
    version: AGENT_BROWSER.version,
    files: await forSystems(macs, async (system) => ({
      url: agentBrowserUrl, integrity: AGENT_BROWSER.integrity, ...(await sizes(agentBrowserUrl)), entry: `bin/agent-browser-${system}`
    }))
  },
  chrome: {
    version: CHROME.version,
    files: await forSystems(macs, async (system) => {
      const arch = system.slice('darwin-'.length);
      const url = `https://storage.googleapis.com/chrome-for-testing-public/${CHROME.version}/mac-${arch}/chrome-mac-${arch}.zip`;
      return {
        url, integrity: `sha256-${Buffer.from(CHROME.sha256[arch], 'hex').toString('base64')}`, size: await sizeOf(url), unpackedSize: CHROME.unpackedSize,
        entry: 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
      };
    })
  }
};
await fs.writeFile(OUTPUT, `${JSON.stringify(programs, null, 2)}\n`);
