import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { resolveClaudeAgentAcpLoaderPath, resolveClaudeAgentAcpPath } from '../agent/acp/AcpConnectionLaunch';
import { resolveClientToolMcpServerPath } from '../agent/clientTools/ClientToolBridge';
import { resolveDesignSkillPackRoot } from '../design/DesignSkillPack';
import { resolveOwnedProcessLauncherPath } from '../process/ownedProcess';
import type { ServerSystem } from '../../shared/host/desktopHost';
import { ProgramDownloads, type ProgramDownloadsOptions } from './ProgramDownloads';

interface AppFiles {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
}

/** Builds the program of a person's own server from this app's files, and downloads what it needs for the server's processor. */
export class ServerProgram {
  private readonly downloads: ProgramDownloads;

  constructor(private readonly app: AppFiles, private readonly options: ProgramDownloadsOptions) {
    this.downloads = new ProgramDownloads(options);
  }

  /** The archive for a server of this system. Who asks removes it; what a stop leaves goes with the next start's partial downloads. */
  async build(system: ServerSystem): Promise<string> {
    const [node, koffi] = [`node-${system}`, `koffi-${system}`] as const;
    this.downloads.needs(system, [node, koffi]);
    if (this.downloads.misses(system)) await this.downloads.download(system);
    const archive = path.join(this.options.root, '.partial', `server-${randomUUID()}.tgz`);
    await packServerProgram(archive, this.app, { node: this.downloads.entry(node)!, koffi: { name: koffi, folder: path.dirname(this.downloads.entry(koffi)!) } });
    return archive;
  }

  shutdown(): Promise<void> {
    return this.downloads.shutdown();
  }
}

/** Packages that the host loads by name; each brings those that it names itself. */
const PACKAGES = ['previewhost', 'yaml'];
/** What no program reads as it runs. */
const UNUSED = /\.(?:map|d\.[cm]?ts)$/u;

/**
 * Writes the program of a server as one archive: `node` beside `app`, which holds this app's own files in
 * the places where the host looks for them in a checkout. `node` and `koffi` are downloads for the server's
 * processor, whose hashes were compared before.
 */
async function packServerProgram(archive: string, app: AppFiles, downloads: { node: string; koffi: { name: string; folder: string } }): Promise<void> {
  const there = { isPackaged: false, resourcesPath: '', appPath: 'app' };
  const files = new Map<string, string>([['node', downloads.node], ['app/package.json', path.join(app.appPath, 'package.json')]]);
  for (const place of [resolveOwnedProcessLauncherPath, resolveClientToolMcpServerPath, resolveClaudeAgentAcpLoaderPath, resolveClaudeAgentAcpPath]) files.set(slashed(place(there)), place(app));
  const add = async (to: string, from: string): Promise<void> => {
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || UNUSED.test(entry.name)) continue;
      if (entry.isDirectory()) await add(`${to}/${entry.name}`, path.join(from, entry.name));
      else files.set(`${to}/${entry.name}`, path.join(from, entry.name));
    }
  };
  for (const part of ['core', 'host', 'shared']) await add(`app/dist-electron/${part}`, path.join(app.appPath, 'dist-electron', part));
  await add(slashed(resolveDesignSkillPackRoot(there)), resolveDesignSkillPackRoot(app));
  await add(`app/node_modules/@koromix/${downloads.koffi.name}`, downloads.koffi.folder);

  const packages = new Set<string>();
  const addPackage = async (name: string, from: string): Promise<void> => {
    let holder = from;
    while (!existsSync(path.join(holder, 'node_modules', name, 'package.json'))) {
      if (holder === app.appPath) throw new Error(`The package ${name} is missing.`);
      holder = path.dirname(holder);
    }
    const folder = path.join(holder, 'node_modules', name);
    if (packages.has(folder)) return;
    packages.add(folder);
    await add(`app/${slashed(path.relative(app.appPath, folder))}`, folder);
    const { dependencies = {} } = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    for (const dependency of Object.keys(dependencies)) await addPackage(dependency, folder);
  };
  for (const name of PACKAGES) await addPackage(name, app.appPath);

  await pipeline(Readable.from(tar(files)), createGzip(), createWriteStream(archive, { mode: 0o600 }));
}

function slashed(file: string): string {
  return file.split(path.sep).join('/');
}

/** The files as `tar` reads them. The app's own can stand in an archive of Electron's, which only its own `fs` reads. */
async function* tar(files: ReadonlyMap<string, string>): AsyncGenerator<Buffer> {
  for (const [name, from] of files) {
    const content = await fs.readFile(from);
    yield tarHeader(name, content.length, name === 'node' ? 0o755 : 0o644);
    yield content;
    yield Buffer.alloc((512 - content.length % 512) % 512);
  }
  yield Buffer.alloc(1024);
}

/** One entry's head in the `ustar` form: a name of up to 100 bytes, and before it a folder of up to 155. */
function tarHeader(name: string, size: number, mode: number): Buffer {
  const cut = name.length > 100 ? name.indexOf('/', name.length - 101) : -1;
  const [folder, file] = [name.slice(0, Math.max(cut, 0)), name.slice(cut + 1)];
  if (file.length > 100 || folder.length > 155 || /[^\x20-\x7e]/u.test(name)) throw new Error(`${name} does not fit into the archive.`);
  const head = Buffer.alloc(512);
  const octal = (value: number, at: number, width: number) => head.write(value.toString(8).padStart(width, '0'), at);
  head.write(file, 0);
  octal(mode, 100, 7);
  octal(0, 108, 7);
  octal(0, 116, 7);
  octal(size, 124, 11);
  octal(0, 136, 11);
  head.write(' '.repeat(8) + '0', 148);
  head.write('ustar\x0000', 257);
  head.write(folder, 345);
  octal(head.reduce((sum, byte) => sum + byte, 0), 148, 6);
  head.write('\0 ', 154);
  return head;
}
