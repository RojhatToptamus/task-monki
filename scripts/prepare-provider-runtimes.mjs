import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * The provider runtimes the macOS app ships: Codex 0.141.0, and
 * `claude-agent-acp` 0.109.0 with the Claude Code binary of its Agent SDK. Both are pinned as
 * development dependencies, so the versions and every tarball's integrity come from
 * `package-lock.json`: each tarball is downloaded from the registry address the lock names and
 * checked against the lock's sha512 before it is unpacked. Nothing here runs a provider binary.
 *
 * `.local/provider-runtimes/<arch>` holds:
 * - `codex/`: the `vendor/<target>` folder of `@openai/codex-darwin-<arch>` (`bin/codex`, its
 *   `codex-path` and `codex-resources`), as Codex lays itself out.
 * - `claude-agent-acp/node_modules/`: the adapter and every package it needs at run time, at the
 *   paths the lock gives them, with only this architecture's Claude Code package. The adapter finds
 *   Claude Code through Node's resolution from the Agent SDK, so the folder is laid out as npm laid
 *   out the development install. The loader is the app's own file, which electron-builder copies
 *   beside the app's other launcher scripts (`extraResources`).
 * - `runtime-manifest.json`: the versions and integrities it was made from.
 */

const execFileAsync = promisify(execFile);
const CODEX = '@openai/codex';
const ADAPTER = '@agentclientprotocol/claude-agent-acp';
const CLAUDE_CODE = '@anthropic-ai/claude-agent-sdk';
const ARCHITECTURES = ['arm64', 'x64'];
const DOWNLOADS = path.resolve('.local', 'provider-runtime-downloads');
const DOWNLOAD_CONCURRENCY = 6;

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('The provider runtimes are packaged only for macOS.');
  }
  const requested = parseArchitectures(process.argv.slice(2));
  const manifest = JSON.parse(await fs.readFile(path.resolve('package.json'), 'utf8'));
  const lock = JSON.parse(await fs.readFile(path.resolve('package-lock.json'), 'utf8'));
  const pins = {
    codex: pinnedVersion(manifest, lock, CODEX),
    adapter: pinnedVersion(manifest, lock, ADAPTER)
  };
  await fs.mkdir(DOWNLOADS, { recursive: true, mode: 0o700 });
  for (const architecture of requested) {
    await prepareArchitecture(architecture, lock, pins);
  }
}

/** A runtime's exact pin in `devDependencies`, which the lock must hold at the top of the tree. */
function pinnedVersion(manifest, lock, name) {
  const pinned = manifest.devDependencies?.[name];
  if (!pinned || !/^\d+\.\d+\.\d+$/u.test(pinned)) {
    throw new Error(`${name} must be pinned to an exact version in devDependencies.`);
  }
  const entry = lock.packages?.[`node_modules/${name}`];
  if (entry?.version !== pinned) {
    throw new Error(`package-lock.json holds ${name} ${entry?.version ?? 'nowhere'}, not the pinned ${pinned}. Run npm install.`);
  }
  return pinned;
}

async function prepareArchitecture(architecture, lock, pins) {
  const target = path.resolve('.local', 'provider-runtimes', architecture);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(path.dirname(target), `.prepare-${architecture}-`));
  try {
    // Codex: its platform package for this architecture, which the lock records for every platform.
    const codexKey = `node_modules/${CODEX}-darwin-${architecture}`;
    const codexEntry = lockEntry(lock, codexKey, architecture);
    if (codexEntry.version !== `${pins.codex}-darwin-${architecture}`) {
      throw new Error(`${codexKey} is ${codexEntry.version}, not Codex ${pins.codex}.`);
    }
    const codexPackage = await unpackVerified(codexEntry, path.join(staging, 'unpacked', 'codex'));
    const vendor = path.join(codexPackage, 'vendor');
    const targets = await fs.readdir(vendor);
    if (targets.length !== 1) throw new Error(`${codexKey} has ${targets.length} vendor targets, not one.`);
    await fs.cp(path.join(vendor, targets[0]), path.join(staging, 'runtime', 'codex'), { recursive: true, verbatimSymlinks: true });
    await assertExecutable(path.join(staging, 'runtime', 'codex', 'bin', 'codex'));

    // claude-agent-acp: the adapter's closure in the lock, unpacked where the lock places each package.
    const closure = adapterClosure(lock, architecture);
    const claudeCodeKey = `node_modules/${CLAUDE_CODE}-darwin-${architecture}`;
    if (!closure.includes(claudeCodeKey)) {
      throw new Error(`The adapter's closure has no ${claudeCodeKey}: package-lock.json does not record it.`);
    }
    const adapterRoot = path.join(staging, 'runtime', 'claude-agent-acp');
    const unpacked = new Map();
    await forEachLimited(closure, DOWNLOAD_CONCURRENCY, async (key) => {
      unpacked.set(key, await unpackVerified(lockEntry(lock, key, architecture), path.join(staging, 'unpacked', key)));
    });
    // In the closure's order, a package before those nested in its own node_modules.
    for (const key of closure) {
      await fs.mkdir(path.dirname(path.join(adapterRoot, key)), { recursive: true });
      await fs.cp(unpacked.get(key), path.join(adapterRoot, key), { recursive: true, verbatimSymlinks: true });
    }
    await assertExecutable(path.join(adapterRoot, claudeCodeKey, 'claude'));

    const record = (key) => ({ path: key, version: lock.packages[key].version, integrity: lock.packages[key].integrity });
    await fs.writeFile(
      path.join(staging, 'runtime', 'runtime-manifest.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        architecture,
        codex: { ...record(codexKey), runtimeVersion: pins.codex },
        claudeAgentAcp: record(`node_modules/${ADAPTER}`),
        claudeCode: record(claudeCodeKey),
        packages: closure.map(record)
      }, null, 2)}\n`,
      { mode: 0o600 }
    );

    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(path.join(staging, 'runtime'), target);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
  console.log(`Prepared provider runtimes for macOS ${architecture}: Codex ${pins.codex}, claude-agent-acp ${pins.adapter}.`);
}

/**
 * Every package the adapter loads, as lock keys: its dependencies, the peers they need and the
 * optional dependencies for macOS on this architecture, each found as Node finds it, from the
 * depending package's own `node_modules` up to the top.
 */
function adapterClosure(lock, architecture) {
  const packages = lock.packages;
  const resolve = (from, name) => {
    for (let base = from; ; base = parentPackage(base)) {
      const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
      if (packages[key]) return key;
      if (!base) return undefined;
    }
  };
  const fits = (entry) => (!entry.os || entry.os.includes('darwin')) && (!entry.cpu || entry.cpu.includes(architecture));
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    const entry = packages[key];
    const peersOptional = entry.peerDependenciesMeta ?? {};
    const wanted = [
      ...Object.keys(entry.dependencies ?? {}).map((name) => ({ name, optional: false })),
      ...Object.keys(entry.peerDependencies ?? {}).map((name) => ({ name, optional: Boolean(peersOptional[name]?.optional) })),
      ...Object.keys(entry.optionalDependencies ?? {}).map((name) => ({ name, optional: true }))
    ];
    for (const { name, optional } of wanted) {
      const found = resolve(key, name);
      if (!found) {
        if (optional) continue;
        throw new Error(`package-lock.json has no ${name}, which ${key} needs.`);
      }
      if (!fits(packages[found])) continue;
      visit(found);
    }
  };
  visit(`node_modules/${ADAPTER}`);
  return [...seen].sort();
}

/** `node_modules/a/node_modules/b` → `node_modules/a`; a top-level package's parent is the root, ''. */
function parentPackage(key) {
  const at = key.lastIndexOf('/node_modules/');
  return at < 0 ? '' : key.slice(0, at);
}

function lockEntry(lock, key, architecture) {
  const entry = lock.packages?.[key];
  if (!entry) {
    throw new Error(`package-lock.json has no ${key}, which macOS ${architecture} needs. Run npm install on a lock that records it.`);
  }
  if (entry.link || entry.inBundle) throw new Error(`${key} is not a registry package in package-lock.json.`);
  if (!entry.resolved?.startsWith('https://registry.npmjs.org/') || !entry.integrity) {
    throw new Error(`${key} has no registry address and integrity in package-lock.json.`);
  }
  return entry;
}

/** Downloads (or reuses) a package's tarball, checks it against the lock, and unpacks its one folder to `destination`. */
async function unpackVerified(entry, destination) {
  const archive = path.join(DOWNLOADS, `${sha512Hex(entry.integrity).slice(0, 16)}-${path.basename(new URL(entry.resolved).pathname)}`);
  if (!(await matchesIntegrity(archive, entry.integrity))) {
    const partial = `${archive}.partial`;
    await fs.rm(partial, { force: true });
    const response = await fetch(entry.resolved, { redirect: 'follow' });
    if (!response.ok || !response.body) {
      throw new Error(`Could not download ${entry.resolved}: ${response.status}`);
    }
    const file = await fs.open(partial, 'wx', 0o600);
    try {
      for await (const chunk of response.body) await file.write(chunk);
    } finally {
      await file.close();
    }
    if (!(await matchesIntegrity(partial, entry.integrity))) {
      await fs.rm(partial, { force: true });
      throw new Error(`${path.basename(entry.resolved)} does not match its integrity in package-lock.json.`);
    }
    await fs.rename(partial, archive);
  }
  const unpacked = `${destination}.tar`;
  await fs.mkdir(unpacked, { recursive: true });
  await execFileAsync('tar', ['-xzf', archive, '-C', unpacked]);
  const roots = await fs.readdir(unpacked);
  if (roots.length !== 1) throw new Error(`${path.basename(archive)} does not hold one package folder.`);
  return path.join(unpacked, roots[0]);
}

/** The lock's sha512 as hex, for a stable download name. */
function sha512Hex(integrity) {
  const digest = sha512Digest(integrity);
  return Buffer.from(digest, 'base64').toString('hex');
}

function sha512Digest(integrity) {
  const digest = integrity.split(/\s+/u).find((part) => part.startsWith('sha512-'))?.slice('sha512-'.length);
  if (!digest) throw new Error(`Integrity ${integrity} has no sha512.`);
  return digest;
}

async function matchesIntegrity(filePath, integrity) {
  const hash = createHash('sha512');
  try {
    for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  return hash.digest('base64') === sha512Digest(integrity);
}

async function assertExecutable(filePath) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile() || (stat.mode & 0o111) === 0 || stat.size === 0) {
    throw new Error(`${filePath} is not an executable file.`);
  }
}

async function forEachLimited(items, limit, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

function parseArchitectures(args) {
  if (args.length === 0) return [process.arch];
  const architectures = args.map((argument) => {
    if (!argument.startsWith('--arch=')) {
      throw new Error(`Unknown provider runtime packaging option: ${argument}`);
    }
    return argument.slice('--arch='.length);
  });
  for (const architecture of architectures) {
    if (!ARCHITECTURES.includes(architecture)) {
      throw new Error(`Unsupported provider runtime architecture: ${architecture}`);
    }
  }
  return [...new Set(architectures)];
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
