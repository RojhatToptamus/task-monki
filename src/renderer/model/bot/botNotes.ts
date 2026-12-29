import { noteSort, type AgentUse, type BotNote, type BotSource } from '../../../shared/bot';
import { whoWorks } from '../../../shared/agentWords';
import type { NoteSpread } from '../../../shared/host/operations/bots';
import { listNames } from '../formatting';

export interface NoteGroup {
  /** Of the project that it is about; absent for what is about the person. */
  repositoryId?: string;
  title: string;
  notes: BotNote[];
}

/** The notes as the page has them: about the person first, then each project with notes. What the bot noticed stands after what the person wants. */
export function noteGroups(notes: readonly BotNote[], projects: ReadonlyArray<{ id: string; name: string }>): NoteGroup[] {
  const sorted = [...notes].sort((left, right) => Number(noteSort(left) === 'NOTICED') - Number(noteSort(right) === 'NOTICED') || right.createdAt.localeCompare(left.createdAt));
  return [
    { title: 'About you', notes: sorted.filter(({ scope }) => scope === 'PERSON') },
    ...projects.map(({ id, name }) => ({ repositoryId: id, title: name, notes: sorted.filter(({ repositoryId }) => repositoryId === id) })).filter((group) => group.notes.length)
  ];
}

const day = (at: string) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' }).format(new Date(at));

/** Where a note or a rule comes from, in one sentence. */
export function sourceLine(source: BotSource, bot: string): string {
  switch (source.kind) {
    case 'SAID': return `You said on ${day(source.at)}: “${source.quote}”`;
    case 'WRITTEN': return `You wrote it on ${day(source.at)}`;
    case 'IMPORTED': return `From ${source.from}, ${day(source.at)}`;
    case 'NOTICED': return `${bot} picked this up on ${day(source.at)}`;
  }
}

/** Where a note about the person counts. */
export function countsWhere(exceptIn: readonly string[], projects: ReadonlyArray<{ id: string; name: string }>): string {
  const names = projects.filter(({ id }) => exceptIn.includes(id)).map(({ name }) => name);
  return names.length ? `Everywhere except ${listNames(names)}` : 'Everywhere';
}

/** What the agents of open tasks know of a change of a note, as the host confirmed it. */
export function spreadLine(done: string, { has, gets }: NoteSpread, taskOf: (taskId: string) => { title: string; use?: AgentUse } | undefined): string {
  const said = (ids: readonly string[], one: string, many: string) => {
    if (!ids.length) return undefined;
    const task = taskOf(ids[0]!);
    if (ids.length > 1 || !task) return `${ids.length} ${ids.length === 1 ? 'agent' : 'agents'} ${ids.length === 1 ? one : many}`;
    return `${task.use ? whoWorks(task.use) : 'Its agent'} ${one}, in ${task.title}`;
  };
  return [done, said(has, 'has it already', 'have it already'), said(gets, 'hears it with its next step', 'hear it with their next step')].filter(Boolean).map((sentence) => `${sentence}.`).join(' ');
}
