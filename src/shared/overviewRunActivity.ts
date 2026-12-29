import type { AgentItemRecord } from './agent';
import { agentMessageText } from './liveWords';
import type { RunRecord } from './contracts';
import {
  buildRunActivityProjection,
  PROJECT_FILES,
  type RunActivityCategory,
  type RunActivityRow,
  type RunActivityStatus,
  type RunActivityTone
} from './runActivity';

export type OverviewActivityKind =
  | 'prose'
  | 'command'
  | 'context'
  | 'file'
  | 'tool'
  | 'request';

export type OverviewActivityIcon =
  | 'message'
  | 'terminal'
  | 'file'
  | 'search'
  | 'edit'
  | 'tool'
  | 'wait'
  | 'error';

export type OverviewActivityDetailKind = 'text' | 'command' | 'path' | 'count';

export interface OverviewActivityLeaf {
  key: string;
  category: RunActivityCategory;
  kind: OverviewActivityKind;
  icon: OverviewActivityIcon;
  label: string;
  detail?: string;
  detailKind?: OverviewActivityDetailKind;
  metric?: string;
  execution?: RunActivityRow['execution'];
  /** What the step does, for a sentence that goes on, such as "Stopped reading README.md". Absent where the detail says it alone, as a command does. */
  doing?: string;
  tone: RunActivityTone;
  status: RunActivityStatus;
  at: string;
  sourceItemIds: string[];
  sourceInteractionIds: string[];
}

export interface OverviewActivityRow extends OverviewActivityLeaf {
  grouped?: boolean;
  defaultOpen?: boolean;
  children?: OverviewActivityLeaf[];
}

const COMMAND_CATEGORIES = new Set<RunActivityCategory>(['bash', 'verify', 'git']);
const CONTEXT_CATEGORIES = new Set<RunActivityCategory>(['read', 'search', 'list']);
const FILE_CATEGORIES = new Set<RunActivityCategory>(['edit', 'write', 'patch']);

export function buildOverviewRunActivityRows(rows: RunActivityRow[]): OverviewActivityRow[] {
  const formatted = rows
    .map(overviewRowFromRunActivity)
    .filter((row): row is OverviewActivityRow => Boolean(row));
  return groupCompletedCommands(formatted);
}

/** What a turn does now, in the words of the chat. `state` is what its mark shows. */
export interface WorkingStep {
  state: 'thinking' | 'reading' | 'running' | 'writing';
  words: string;
  /** What a running command wrote so far. */
  output?: string;
}

const THINKING: WorkingStep = { state: 'thinking', words: 'Thinking' };

/** `last`: the newest thing in the turn, a step or the agent's own words (`WORDS`). Every place that says what an agent does now asks here. */
export function workingStep(status: RunRecord['status'], last: OverviewActivityLeaf | 'WORDS' | undefined): WorkingStep {
  if (status === 'QUEUED' || status === 'STARTING') return { state: 'thinking', words: 'Starting' };
  if (status === 'INTERRUPTING') return { state: 'thinking', words: 'Stopping' };
  if (last === 'WORDS') return { state: 'writing', words: 'Writing' };
  if (last?.status !== 'active') return THINKING;
  const object = stepObject(last.detail, last.detailKind);
  const output = last.execution?.output;
  switch (last.kind) {
    case 'command': return { state: 'running', words: `Running ${object ?? 'a command'}`, ...(output ? { output } : {}) };
    case 'context': return { state: 'reading', words: `${last.label} ${object ?? 'files'}` };
    case 'file': return { state: 'running', words: `Changing ${object ?? 'files'}` };
    default: return { state: 'running', words: `${last.label} ${object ?? 'a tool'}` };
  }
}

/** The same from the stored records of a turn, for a place that shows no more of it. `cwd`: its folder, which its paths leave out. */
export function workingStepOf(run: RunRecord, items: readonly AgentItemRecord[], cwd?: string): WorkingStep {
  const began = (item: AgentItemRecord) => item.providerStartedAt ?? item.createdAt;
  const last = items.filter((item) => item.runId === run.id && item.type !== 'USER_MESSAGE' && item.type !== 'PLAN' && (item.type !== 'AGENT_MESSAGE' || agentMessageText(item).trim()))
    .reduce<AgentItemRecord | undefined>((newest, item) => (!newest || began(item) >= began(newest) ? item : newest), undefined);
  if (last?.type === 'AGENT_MESSAGE') return workingStep(run.status, 'WORDS');
  const row = last && buildRunActivityProjection({ run, items: [last], groupContext: false, ...(cwd ? { cwd } : {}) }).rows.at(-1);
  return workingStep(run.status, row && overviewRowFromRunActivity(row));
}

const OBJECT_LIMIT = 60;

/** The object of a step as a line can hold it: a command's first line, without the way to its folder. */
export function stepObject(detail: string | undefined, kind: string | undefined): string | undefined {
  let text = detail?.split('\n')[0]?.trim();
  if (!text) return undefined;
  if (kind === 'command') text = text.replace(/^cd\s+\S+\s*&&\s*/u, '');
  return text.length > OBJECT_LIMIT ? `${text.slice(0, OBJECT_LIMIT - 1).trimEnd()}…` : text;
}

export function overviewActivitySummary(row: OverviewActivityLeaf): string {
  return [row.label, row.detail, row.metric].filter(Boolean).join(' ');
}

function overviewRowFromRunActivity(row: RunActivityRow): OverviewActivityRow | undefined {
  if (row.category === 'other' && row.label === 'Progress') {
    return overviewMessageRow(row);
  }
  if (COMMAND_CATEGORIES.has(row.category) || row.category === 'error') {
    return overviewCommandRow(row);
  }
  if (CONTEXT_CATEGORIES.has(row.category)) {
    return overviewContextRow(row);
  }
  if (FILE_CATEGORIES.has(row.category)) {
    return overviewFileRow(row);
  }
  if (row.category === 'permission' || row.category === 'question') {
    return copyRow(row, {
      kind: 'request',
      icon: 'wait',
      label: row.category === 'permission' ? 'Waiting' : 'Question',
      detail: row.detail,
      detailKind: 'text'
    });
  }
  return copyRow(row, { kind: 'tool', icon: toolIcon(row.category), ...toolWords(row), detailKind: 'text', ...(row.own ? { doing: row.own } : {}) });
}

/** What a tool does or did. A call to one of Task Monki's own says it already. */
function toolWords(row: RunActivityRow): { label: string; detail?: string } {
  const active = row.status === 'active';
  if (row.own || row.category === 'other') return { label: row.label, detail: row.detail };
  if (row.category === 'compaction') return { label: active ? 'Shortening' : 'Shortened', detail: 'its memory' };
  if (row.category !== 'web') return { label: active ? 'Using' : 'Used', detail: row.detail };
  if (!row.detail) return { label: active ? 'Searching' : 'Searched', detail: 'the web' };
  return /^https?:/iu.test(row.detail) ? { label: active ? 'Reading' : 'Read', detail: row.detail }
    : { label: active ? 'Searching for' : 'Searched for', detail: row.detail };
}

function overviewMessageRow(row: RunActivityRow): OverviewActivityRow | undefined {
  const text = row.detail?.trim();
  if (!text || !isUsefulProgressMessage(text)) {
    return undefined;
  }
  return copyRow(row, {
    kind: 'prose',
    icon: 'message',
    label: text,
    detail: undefined,
    detailKind: undefined
  });
}

function overviewCommandRow(row: RunActivityRow): OverviewActivityRow {
  // The command as the agent ran it; a row without one says what happened in its label alone.
  const command = row.detail?.trim() || undefined;
  const shown = { detail: command, detailKind: command ? 'command' as const : undefined };
  if (row.status === 'active') {
    return copyRow(row, { kind: 'command', icon: 'terminal', label: command ? 'Running' : 'Running command', ...shown, metric: undefined });
  }
  if (row.status === 'failed') {
    return copyRow(row, { kind: 'command', icon: 'error', label: 'Command failed', ...shown, metric: row.metric });
  }
  return copyRow(row, { kind: 'command', icon: 'terminal', label: command ? 'Ran' : 'Ran command', ...shown, metric: durationCopy(row.metric) });
}

function overviewContextRow(row: RunActivityRow): OverviewActivityRow {
  const words = CONTEXT_WORDS[row.category as keyof typeof CONTEXT_WORDS];
  return copyRow(row, {
    kind: 'context',
    icon: row.category === 'search' ? 'search' : 'file',
    // A group is told as done: its steps say each how they went.
    label: row.grouped ? words[1] : said(words, row),
    ...(row.detail ? { doing: `${words[0].toLowerCase()} ${row.detail}` } : {}),
    detail: row.detail,
    detailKind: row.grouped ? 'count' : row.category === 'search' || row.detail === PROJECT_FILES ? 'text' : 'path',
    metric: row.metric,
    children: mapChildren(row)
  });
}

function overviewFileRow(row: RunActivityRow): OverviewActivityRow {
  const words = FILE_WORDS[row.label.toLowerCase()] ?? FILE_WORDS.edit!;
  return copyRow(row, {
    kind: 'file',
    icon: row.category === 'write' ? 'file' : 'edit',
    label: said(words, row),
    ...(row.detail ? { doing: `${words[0].toLowerCase()} ${row.detail}` } : {}),
    detail: row.detail,
    detailKind: 'path',
    metric: row.metric
  });
}

function copyRow(
  row: RunActivityRow,
  overrides: Pick<OverviewActivityRow, 'kind' | 'icon' | 'label'> &
    Partial<Pick<OverviewActivityRow, 'detail' | 'detailKind' | 'metric' | 'children' | 'doing'>>
): OverviewActivityRow {
  return {
    key: `overview:${row.key}`,
    category: row.category,
    kind: overrides.kind,
    icon: overrides.icon,
    label: overrides.label,
    detail: overrides.detail,
    detailKind: overrides.detailKind,
    metric: 'metric' in overrides ? overrides.metric : row.metric,
    execution: row.execution,
    ...(overrides.doing ? { doing: overrides.doing } : {}),
    tone: row.tone,
    status: row.status,
    at: row.at,
    sourceItemIds: row.sourceItemIds,
    sourceInteractionIds: row.sourceInteractionIds,
    grouped: row.grouped,
    children: overrides.children
  };
}

function mapChildren(row: RunActivityRow): OverviewActivityLeaf[] | undefined {
  const children = row.children
    ?.map(overviewRowFromRunActivity)
    .filter((child): child is OverviewActivityRow => Boolean(child))
    .map(({ grouped: _grouped, defaultOpen: _defaultOpen, children: _children, ...child }) => child);
  return children && children.length > 0 ? children : undefined;
}

function groupCompletedCommands(rows: OverviewActivityRow[]): OverviewActivityRow[] {
  const grouped: OverviewActivityRow[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    if (!isCompletedCommand(row)) {
      grouped.push(row);
      index += 1;
      continue;
    }

    const children = [toLeaf(row)];
    let next = index + 1;
    while (next < rows.length && isCompletedCommand(rows[next])) {
      children.push(toLeaf(rows[next]));
      next += 1;
    }

    grouped.push(children.length > 1 ? commandGroupRow(children) : row);
    index = next;
  }
  return grouped;
}

function isCompletedCommand(row: OverviewActivityRow): boolean {
  return row.kind === 'command' && row.status === 'completed';
}

function commandGroupRow(children: OverviewActivityLeaf[]): OverviewActivityRow {
  return {
    key: `overview:commands:${children[0].key}`,
    category: 'bash',
    kind: 'command',
    icon: 'terminal',
    label: 'Ran',
    detail: `${children.length} commands`,
    detailKind: 'count',
    tone: 'neutral',
    status: 'completed',
    at: children.at(-1)?.at ?? children[0].at,
    sourceItemIds: unique(children.flatMap((child) => child.sourceItemIds)),
    sourceInteractionIds: unique(children.flatMap((child) => child.sourceInteractionIds)),
    grouped: true,
    defaultOpen: false,
    children
  };
}

function toLeaf(row: OverviewActivityRow): OverviewActivityLeaf {
  const { grouped: _grouped, defaultOpen: _defaultOpen, children: _children, ...leaf } = row;
  return leaf;
}

function durationCopy(metric: string | undefined): string | undefined {
  if (metric && /^\d+\s*ms$/.test(metric) && Number.parseInt(metric, 10) < 1000) return undefined;
  const duration = readableDuration(metric);
  return duration ? `for ${duration}` : undefined;
}

function readableDuration(metric: string | undefined): string | undefined {
  if (!metric) {
    return undefined;
  }
  const minutesMatch = /^(\d+):(\d{2})$/.exec(metric);
  if (minutesMatch) {
    const minutes = Number(minutesMatch[1]);
    const seconds = Number(minutesMatch[2]);
    if (minutes === 0) {
      return `${seconds}s`;
    }
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }
  const msMatch = /^(\d+)\s*ms$/.exec(metric);
  if (msMatch) {
    return `${msMatch[1]}ms`;
  }
  if (/^\d+s$/.test(metric) || /^\d+m(?:\s+\d+s)?$/.test(metric)) {
    return metric;
  }
  return undefined;
}

/** A step while it runs, once it is over, and where it failed. */
type StepWords = readonly [doing: string, did: string, failed: string];

const CONTEXT_WORDS = {
  read: ['Reading', 'Read', 'Could not read'],
  search: ['Searching', 'Searched', 'Could not search'],
  list: ['Listing', 'Listed', 'Could not list']
} as const satisfies Partial<Record<RunActivityCategory, StepWords>>;

const FILE_WORDS: Readonly<Record<string, StepWords>> = {
  write: ['Writing', 'Wrote', 'Could not write'],
  delete: ['Deleting', 'Deleted', 'Could not delete'],
  patch: ['Patching', 'Patched', 'Could not patch'],
  edit: ['Editing', 'Edited', 'Could not edit']
};

function said([doing, did, failed]: StepWords, row: RunActivityRow): string {
  return row.status === 'active' ? doing : row.status === 'failed' ? failed : did;
}

function toolIcon(category: RunActivityCategory): OverviewActivityIcon {
  if (category === 'web') {
    return 'search';
  }
  if (category === 'error') {
    return 'error';
  }
  return 'tool';
}

function isUsefulProgressMessage(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[.!?]+$/g, '').trim();
  if (!normalized) {
    return false;
  }
  return !new Set([
    'working',
    'working now',
    'continuing',
    'proceeding',
    'done',
    'ok',
    'okay'
  ]).has(normalized);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
