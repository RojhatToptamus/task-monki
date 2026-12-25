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

// None of these is a dependency. OpenCode's packages, Grok's files and Antigravity's are their makers' own.
const OPENCODE_VERSION = '2.6.7';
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

// Google publishes each version of its CLI at an address of its own, which its release manifest names
// with the SHA-512: https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<system>.json
const ANTIGRAVITY = {
  version: '1.6.4',
  root: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/',
  files: {
    'darwin-arm64': ['darwin-arm/cli_mac_arm64.tar.gz', 'e250fdfbb7203499e66f1516668378a42695ce4500808cfc2bed571579c0f567d66fd7918c60782021685642cf4ac1ccb371f8785e5b3c69b6ea97b6b43c31e9'],
    'darwin-x64': ['darwin-x64/cli_mac_x64.tar.gz', '722eef2cb110c311eda0ea161cc87234d87591f52c3af3c87f4f1c64071fd4cbcf273ac4f4670f06d2f17dfc2dfaa493c0eccf3b672d58e97453da4eddc68d3e'],
    'linux-arm64': ['linux-arm/cli_linux_arm64.tar.gz', '4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265'],
    'linux-x64': ['linux-x64/cli_linux_x64.tar.gz', 'ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272'],
    'win32-arm64': ['windows-arm/cli_windows_arm64.exe', '341f64047dc01d631ff023af9f739989812cd476f9d5137e1e986a286154308f57fdf298b05fe659db6fb5d92cc0cde8ef722db683bce0fc1a2c5f8f05a6ab2d'],
    'win32-x64': ['windows-x64/cli_windows_x64.exe', '23a63ac81eac53b55b62f41638b684a38c80a961a875999e71a14279e6e338582264a270c1fa09871006522839c3af8dd1e22a980f14e6e6728c90fced14bb2c']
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
  const name = `@opencode/cli-${system.replace('win32', 'windows')}`;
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

/** What a `.tar.gz` unpacks to: gzip keeps it in the last four bytes. */
async function tarSizeOf(url) {
  const response = await fetch(url, { headers: { range: 'bytes=-4' } });
  return Buffer.from(await response.arrayBuffer()).readUInt32LE();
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
  antigravity: {
    version: ANTIGRAVITY.version,
    files: await forSystems(systems, async (system) => {
      const [file, sha512] = ANTIGRAVITY.files[system];
      const url = `${ANTIGRAVITY.root}${file}`;
      const windows = system.startsWith('win32');
      return {
        url, integrity: `sha512-${Buffer.from(sha512, 'hex').toString('base64')}`, size: await sizeOf(url),
        ...(windows ? { unpackedSize: 0, entry: 'agy.exe' } : { unpackedSize: await tarSizeOf(url), entry: 'antigravity', flat: true })
      };
    })
  },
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
