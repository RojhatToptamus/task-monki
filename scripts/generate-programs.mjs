import fs from 'node:fs/promises';

/**
 * Writes `src/core/programs/programs.json`: the programs the app downloads when a person asks for
 * them, each with its address, hash and sizes for every system. Codex, the Agent SDK and Claude Code
 * come from `package-lock.json`, and their sizes from the registry. Run it after one of them changes;
 * `ProgramDownloads.test.ts` fails while the list and the lock differ.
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

// Design's browser runs on macOS alone and is no dependency, so its pins are here.
const AGENT_BROWSER = { version: '0.34.0', integrity: 'sha512-eR6Ey4I/DMs9zZ60b3ziV6pgLIgpxXWzggr3dfFbtskLmeXPJAgXCIIwVL4PihVYJqEUpvWgUKlZ2CIjY1u44g==' };
const CHROME = {
  version: '152.0.7977.54',
  unpackedSize: 372284714,
  sha256: {
    arm64: '0c8741d580076b3a8add518ddbb674183992d005cdee37a4875948c9f2748d2a',
    x64: '4a025d87c48da55bae94a907c0da052512a7fdaeda6bb6bbd78085836a7dafbd'
  }
};

const lock = JSON.parse(await fs.readFile('package-lock.json', 'utf8')).packages;

/** A package of the lock, unpacked with `entry` as the file the app runs or loads. */
async function locked(name, entry) {
  const { resolved, integrity } = lock[`node_modules/${name}`];
  if (!resolved.startsWith(REGISTRY)) throw new Error(`${name} does not come from ${REGISTRY}.`);
  return { url: resolved, integrity, ...(await sizes(resolved)), entry };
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
