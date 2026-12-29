import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BOT_LIMITS } from '../../shared/bot';
import type { BotImport as Import } from '../../shared/host/operations/bots';
import type { BotHost } from './BotHost';
import { givesPermission } from './givesPermission';

type Found = Import['notes'][number];

const MOST_FILES = 500;
const MOST_BYTES = 64 * 1024;
/** Notes of a project are chosen at first if they are not older. */
const CHOSEN_WITHIN = 30 * 24 * 60 * 60_000;
const MOST_TEXT = 240;
const CODEX_FILES = [['memories_v2', 'memory_summary.md'], ['memories', 'memory_summary.md'], ['MEMORY.md']] as const;

/** Reads what the person's agents noted before there was a bot. It follows no link, writes nothing and starts no agent. */
export class BotImport {
  constructor(private readonly host: Pick<BotHost, 'stores' | 'agentHomes' | 'now'>) {}

  async read(): Promise<Import> {
    const { claude, codex } = await this.host.agentHomes();
    const found = [...await this.ofClaude(claude), ...await this.ofCodex(codex)];
    const known = await this.host.stores.bots.list('notes');
    const wanted = found.filter(({ text }) => !givesPermission(text));
    const seen = new Set<string>();
    const fresh = wanted.filter(({ id, text, repositoryId }) => {
      const key = `${repositoryId ?? ''} ${text.toLowerCase()}`;
      if (seen.has(key) || known.some((note) => note.id === id || (note.state === 'ACTIVE' && note.repositoryId === repositoryId && note.text.toLowerCase() === text.toLowerCase()))) return false;
      return Boolean(seen.add(key));
    });
    return { notes: this.withinRoom(fresh, known.filter(({ state }) => state === 'ACTIVE')), skipped: found.length - wanted.length };
  }

  /** No more are chosen at first than there is room for. The person can still choose others in their place. */
  private withinRoom(notes: Found[], active: ReadonlyArray<{ repositoryId?: string }>): Found[] {
    const left = new Map<string, number>();
    return notes.map((note) => {
      if (!note.chosen) return note;
      const place = note.repositoryId ?? '';
      const most = note.repositoryId ? BOT_LIMITS.notesOfProject : BOT_LIMITS.notesAboutPerson;
      const room = left.get(place) ?? most - active.filter(({ repositoryId }) => (repositoryId ?? '') === place).length;
      left.set(place, room - 1);
      return { ...note, chosen: room > 0 };
    });
  }

  private async ofClaude(homes: readonly string[]): Promise<Found[]> {
    const projects = new Map<string, string[]>();
    for (const { id, path: folder, noProject, kind } of (await this.host.stores.tasks.snapshot()).repositories) {
      if (noProject || kind === 'DESIGN_MANAGED') continue;
      const name = folder.replace(/[^A-Za-z0-9]/gu, '-');
      projects.set(name, [...projects.get(name) ?? [], id]);
    }
    const found: Found[] = [];
    let left = MOST_FILES;
    for (const home of homes) {
      for (const [name, ids] of projects) {
        const folder = path.join(home, 'projects', name, 'memory');
        for (const file of await filesIn(home, folder)) {
          if (file === 'MEMORY.md' || !file.endsWith('.md') || left <= 0) continue;
          left -= 1;
          const read = await readPlain(home, path.join(folder, file));
          const note = read && frontMatter(read.text);
          if (!note) continue;
          const person = note.type === 'user' || note.type === 'feedback';
          // Two projects can have one folder there, and then nobody knows which of them a note is about.
          if (!person && (note.type !== 'project' || ids.length > 1)) continue;
          found.push({
            id: idOf('claude', person ? '' : ids[0]!, note.description), from: 'Claude', text: note.description, scope: person ? 'PERSON' : 'PROJECT', ...(person ? {} : { repositoryId: ids[0]! }),
            at: read.at, chosen: person || this.host.now().getTime() - Date.parse(read.at) <= CHOSEN_WITHIN
          });
        }
      }
    }
    return found;
  }

  /** Codex does not say what a line is about, so none of them is chosen at first. */
  private async ofCodex(homes: readonly string[]): Promise<Found[]> {
    const found: Found[] = [];
    for (const home of homes) {
      for (const parts of CODEX_FILES) {
        const read = await readPlain(home, path.join(home, ...parts));
        for (const [, item] of read?.text.matchAll(/^[ \t]*[-*][ \t]+(.+)$/gmu) ?? []) {
          const text = plain(item!);
          if (text && text.length <= MOST_TEXT) found.push({ id: idOf('codex', text), from: 'Codex', text, scope: 'PERSON', at: read!.at, chosen: false });
        }
      }
    }
    return found;
  }
}

const idOf = (...parts: string[]) => `import-${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 24)}`;
const plain = (text: string) => text.replace(/[\s\p{C}]+/gu, ' ').trim();

/** The description and the type in the head of a note. A head that is cut or strange gives none. */
function frontMatter(text: string): { description: string; type: string } | undefined {
  const head = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text)?.[1];
  const value = (name: string) => plain(new RegExp(`^[ \\t]*${name}:[ \\t]*(.+)$`, 'mu').exec(head ?? '')?.[1] ?? '').replace(/^(["'])(.*)\1$/u, '$2').trim();
  const [description, type] = [value('description'), value('type')];
  // A block of YAML has only its mark on this line.
  if (!description || !type || /^[|>][+-]?\d?$/u.test(description)) return undefined;
  return { description: description.length <= MOST_TEXT ? description : `${description.slice(0, MOST_TEXT - 1).trimEnd()}…`, type };
}

/** Whether every folder from the home on is one itself and no link. */
async function hasNoLink(home: string, folder: string): Promise<boolean> {
  let at = home;
  for (const part of ['', ...path.relative(home, folder).split(path.sep).filter(Boolean)]) {
    at = path.join(at, part);
    const seen = await fs.lstat(at).catch(() => undefined);
    // The home itself can be a link that the person made.
    if (part ? !seen?.isDirectory() : !seen) return false;
  }
  return true;
}

async function filesIn(home: string, folder: string): Promise<string[]> {
  if (!await hasNoLink(home, folder)) return [];
  return (await fs.readdir(folder).catch(() => [])).sort();
}

async function readPlain(home: string, file: string): Promise<{ text: string; at: string } | undefined> {
  if (!await hasNoLink(home, path.dirname(file))) return undefined;
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
  try {
    const stat = await handle?.stat();
    if (!handle || !stat?.isFile() || stat.size > MOST_BYTES) return undefined;
    return { text: await handle.readFile('utf8'), at: stat.mtime.toISOString() };
  } finally {
    await handle?.close();
  }
}
