import fs from 'node:fs/promises';
import { writePrivateJson } from '../connectionKeys';
import { isServerName } from './ssh';

/**
 * The servers that the person added, by the names that their `ssh` knows, and the one that shows. Main
 * keeps them in a file of its own, so the next start opens on the same computer.
 */
export class ServerList {
  private kept: readonly string[] = [];
  private current: string | undefined;
  private file = '';

  get names(): readonly string[] {
    return this.kept;
  }

  /** Undefined for this computer. */
  get shown(): string | undefined {
    return this.current;
  }

  /** Reads what an earlier start kept in `file`. One that cannot be read keeps none. */
  async load(file: string): Promise<void> {
    this.file = file;
    const stored = await fs.readFile(file, 'utf8').then((text) => JSON.parse(text) as { names?: unknown; shown?: unknown } | null).catch(() => undefined);
    const names = Array.isArray(stored?.names) ? stored.names : [];
    this.kept = [...new Set(names.filter((name): name is string => typeof name === 'string' && isServerName(name)))];
    this.current = this.kept.find((name) => name === stored?.shown);
  }

  /** Adds a server and shows it. One that is there already only shows. */
  async add(name: unknown): Promise<void> {
    const added = typeof name === 'string' ? name.trim() : '';
    if (!isServerName(added)) throw new Error('ssh cannot use this name. Write it as in "ssh my-server" or "ssh me@10.0.0.4".');
    if (!this.kept.includes(added)) this.kept = [...this.kept, added];
    await this.show(added);
  }

  async show(name: unknown): Promise<void> {
    if (name !== undefined && !this.kept.some((kept) => kept === name)) throw new Error('This server is not in the list.');
    this.current = name as string | undefined;
    await this.write();
  }

  /** Takes a server off the list. If it shows, this computer does from then on. */
  async forget(name: unknown): Promise<void> {
    this.kept = this.kept.filter((kept) => kept !== name);
    if (this.current === name) this.current = undefined;
    await this.write();
  }

  private write(): Promise<void> {
    return writePrivateJson(this.file, { names: this.kept, ...(this.current ? { shown: this.current } : {}) });
  }
}
