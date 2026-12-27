import { useMemo, useRef, useState, type ReactNode } from 'react';
import { isBusy, type ChatRow, type ListStep } from '../../model/chat/chatList';
import { Checkbox } from '../../parts/Checkbox';
import type { MenuItem } from '../../parts/Menu';
import { ConfirmDialog } from '../../parts/Dialog';
import { folderGoes } from '../AppOverlays';
import { failureNotice } from '../failure';
import { useNotify } from '../NotifyContext';
import { Presence } from '../../parts/presence';
import { keysName, keysPressed, type Keys } from '../../parts/shortcut';

/** What a page's host does with the rows of its list. */
export interface ListHost {
  /** Shows one, or a new one. */
  open(id: string | undefined, sideChatId?: string): void;
  begin?(): void;
  find?(): void;
  openTask?(id: string): void;
  rename(id: string, title: string): Promise<unknown>;
  pin(ids: readonly string[], pinned: boolean, before?: string): Promise<unknown>;
  mark(id: string, read: boolean): Promise<unknown>;
  archive(id: string): Promise<unknown>;
  restore(id: string): Promise<unknown>;
  /** `worktree`: its folder on this computer goes too, with these files that no commit has. */
  remove(id: string, worktree: boolean, ignoredFiles: string[]): Promise<unknown>;
  /** The files that would go with its folder and are in no commit. */
  ignoredFiles?(id: string): Promise<string[]>;
  /** Those that a search finds, archived ones too. */
  search(query: string): Promise<readonly string[]>;
  /** Reads the list again. */
  refresh(): Promise<unknown>;
}

/** How a page names what it lists. */
export interface ListWords {
  /** At the start of a sentence, and inside one. */
  One: string;
  one: string;
  many: string;
  /** What goes with one, and what stays, before it is deleted. */
  deleting(rows: readonly ChatRow[]): string;
}

/** The keys of the steps, as a person knows them from other apps with chats. */
export const STEP_KEYS: Partial<Record<ListStep, Keys>> = {
  pin: { code: 'KeyP', name: 'P', alt: true },
  rename: { code: 'KeyR', name: 'R', alt: true },
  mark: { code: 'KeyU', name: 'U', shift: true },
  archive: { code: 'KeyA', name: 'A', shift: true }
};

export interface ListSteps {
  /** The rows with what the person just did to them, before the host's own list says it. */
  rows: readonly ChatRow[] | undefined;
  /** Counts the person's own steps: each one shows at once, also under the pointer. */
  moved: number;
  /** The one set of steps, for a row's menu, a right click and the title of the open chat. */
  items(rows: readonly ChatRow[], onRename: (id: string) => void): MenuItem[];
  run(step: ListStep, rows: readonly ChatRow[], onRename: (id: string) => void): void;
  rename(id: string, title: string): void;
  move(id: string, before: string | undefined): Promise<void>;
  /** Does the step whose keys these are; false where they are none. */
  keys(event: KeyboardEvent, rows: readonly ChatRow[], onRename: (id: string) => void): boolean;
  dialog: ReactNode;
  /** The dialog is open. */
  asks: boolean;
}

type Patch = Partial<ChatRow> | null;

interface Offer {
  step: ListStep;
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  danger?: true;
  separated?: true;
}

export function useListSteps({ rows: read, open, host, words, onAway }: {
  rows: readonly ChatRow[] | undefined;
  open: string | undefined;
  host: ListHost;
  words: ListWords;
  /** Rows leave the list: none of them is chosen any more. */
  onAway(): void;
}): ListSteps {
  const notify = useNotify();
  const [patches, setPatches] = useState<ReadonlyMap<string, Patch>>(new Map());
  const [moved, setMoved] = useState(0);
  const [deleting, setDeleting] = useState<readonly ChatRow[]>();
  const [ignored, setIgnored] = useState<ReadonlyMap<string, string[]>>(new Map());
  const [folders, setFolders] = useState(false);
  const latest = useRef({ host, open });
  latest.current = { host, open };
  const rows = useMemo(() => (patches.size ? read?.flatMap((row) => {
    const patch = patches.get(row.id);
    return patch === null ? [] : patch ? [{ ...row, ...patch }] : [row];
  }) : read), [patches, read]);

  /** Shows the change at once and lets the host's list take over once it is read. What fails goes back, with a word. */
  const change = async (next: ReadonlyMap<string, Patch>, work: (id: string) => Promise<unknown>, fallback: string): Promise<string[]> => {
    setPatches((known) => new Map([...known, ...next]));
    setMoved((count) => count + 1);
    const ids = [...next.keys()];
    const results = await Promise.allSettled(ids.map(async (id) => work(id)));
    await latest.current.host.refresh().catch(() => undefined);
    setPatches((known) => new Map([...known].filter(([id]) => !next.has(id))));
    setMoved((count) => count + 1);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      const { message, action } = failureNotice(failed.reason, fallback);
      notify(message, 'error', action);
    }
    return ids.filter((_id, index) => results[index]!.status === 'fulfilled');
  };
  const each = (list: readonly ChatRow[], patch: Patch) => new Map(list.map((row) => [row.id, patch] as const));
  const named = (list: readonly unknown[]) => (list.length === 1 ? words.One : `${list.length} ${words.many}`);

  const pin = async (list: readonly ChatRow[], pinned: boolean, before?: string) => {
    const at = before ? read?.find((row) => row.id === before)?.pinned : undefined;
    const last = Math.max(0, ...(read ?? []).map((row) => row.pinned ?? 0));
    const ids = list.map((row) => row.id);
    let sent: Promise<unknown> | undefined;
    await change(new Map(list.map((row, index) => [row.id, { pinned: pinned ? (at ? at - 0.5 : last + 1) + index / 1_000 : undefined }])),
      () => (sent ??= latest.current.host.pin(ids, pinned, before)), 'The order was not changed.');
  };
  const restore = async (list: readonly ChatRow[], shown?: string) => {
    await change(each(list, { archived: undefined }), (id) => latest.current.host.restore(id), `${words.One} was not restored.`);
    if (shown) latest.current.host.open(shown);
  };
  const archive = async (list: readonly ChatRow[]) => {
    const free = list.filter((row) => !isBusy(row));
    const shown = free.find((row) => row.id === latest.current.open)?.id;
    if (shown) latest.current.host.open(undefined);
    onAway();
    const done = new Set(await change(each(free, null), (id) => latest.current.host.archive(id), `${words.One} was not archived.`));
    const gone = free.filter((row) => done.has(row.id));
    if (!gone.length) return;
    const left = list.length - free.length;
    notify(`${named(gone)} archived.${left ? ` ${left} still ${left === 1 ? 'works' : 'work'}.` : ''}`, 'success', {
      label: 'Undo', onSelect: () => void restore(gone, shown && done.has(shown) ? shown : undefined)
    });
  };
  /** The question stands with all it says, so what would go is read first. Where it cannot be read, the host names it as it refuses. */
  const ask = async (list: readonly ChatRow[]) => {
    const { ignoredFiles } = latest.current.host;
    const found = await Promise.all(list.filter((row) => row.worktree && ignoredFiles).map(async (row) => [row.id, await ignoredFiles!(row.id).catch(() => [])] as const));
    setIgnored(new Map(found));
    setFolders(false);
    setDeleting(list);
  };
  const remove = async (list: readonly ChatRow[]) => {
    setDeleting(undefined);
    onAway();
    if (list.some((row) => row.id === latest.current.open)) latest.current.host.open(undefined);
    await change(each(list, null), (id) => latest.current.host.remove(id, folders && list.some((row) => row.id === id && row.worktree), ignored.get(id) ?? []), `${words.One} was not deleted.`);
  };

  const run: ListSteps['run'] = (step, list, onRename) => {
    const [first] = list;
    if (!first) return;
    switch (step) {
      case 'pin': void pin(list, !list.every((row) => row.pinned)); return;
      case 'rename': onRename(first.id); return;
      case 'mark': {
        const seen = list.some((row) => row.unread);
        const answered = list.filter((row) => row.answered);
        void change(each(answered, { unread: !seen }), (id) => latest.current.host.mark(id, seen), `${words.One} was not marked.`);
        return;
      }
      case 'task': latest.current.host.openTask?.(first.id); return;
      case 'archive': void archive(list); return;
      case 'restore': void restore(list); return;
      case 'delete': void ask(list); return;
    }
  };
  /** The steps that these rows can take, and the words of each. */
  const offered = (list: readonly ChatRow[]): Offer[] => {
    const [first] = list;
    if (!first) return [];
    const one = list.length === 1;
    const all = one ? '' : ` ${named(list)}`;
    const busy = list.every(isBusy) ? { disabled: true, disabledReason: 'Stop the agent first.' } : {};
    const last = { step: 'delete' as const, label: `Delete${all}…`, danger: true as const, separated: true as const, ...busy };
    const taken = (offer: Offer) => list.every((row) => !row.steps || row.steps.includes(offer.step));
    if (list.every((row) => row.archived)) return [{ step: 'restore' as const, label: `Restore${all}` }, last].filter(taken);
    const seen = list.some((row) => row.unread);
    return [
      { step: 'pin' as const, label: `${list.every((row) => row.pinned) ? 'Unpin' : 'Pin'}${all}` },
      ...(one ? [{ step: 'rename' as const, label: 'Rename' }] : []),
      { step: 'mark' as const, label: `Mark${all} as ${seen ? 'read' : 'unread'}`, ...(list.some((row) => row.answered) ? {} : { disabled: true }) },
      ...(one && first.task && host.openTask ? [{ step: 'task' as const, label: 'Open task' }] : []),
      { step: 'archive' as const, label: `Archive${all}`, ...busy },
      last
    ].filter(taken);
  };

  return {
    rows,
    moved,
    items: (list, onRename) => offered(list).map(({ step, ...item }) => {
      const keys = STEP_KEYS[step];
      return { id: step, ...item, ...(keys ? { shortcut: keysName(keys) } : {}), onSelect: () => run(step, list, onRename) };
    }),
    run,
    rename: (id, title) => {
      const name = title.trim();
      if (!name || name === read?.find((row) => row.id === id)?.title) return;
      void change(new Map([[id, { title: name }]]), () => latest.current.host.rename(id, name), 'The name was not changed.');
    },
    move: (id, before) => pin((read ?? []).filter((row) => row.id === id), true, before),
    keys: (event, list, onRename) => {
      const step = offered(list).find((item) => {
        const keys = STEP_KEYS[item.step];
        return keys && keysPressed(event, keys);
      });
      if (!step) return false;
      if (!step.disabled) run(step.step, list, onRename);
      return true;
    },
    asks: deleting !== undefined,
    dialog: (
      <Presence>{deleting ? (
        <ConfirmDialog title={deleting.length === 1 ? `Delete “${deleting[0]!.title}”?` : `Delete ${named(deleting)}?`} body={words.deleting(deleting)}
          confirmLabel={`Delete ${deleting.length === 1 ? words.one : named(deleting)}`}
          onCancel={() => setDeleting(undefined)} onConfirm={() => void remove(deleting)}>
          {deleting.some((row) => row.worktree) ? (
            <Checkbox label={`Also delete ${deleting.length === 1 ? 'its worktree' : 'their worktrees'}`} note={folderGoes(deleting.length, [...new Set([...ignored.values()].flat())])} checked={folders} onChange={setFolders} />
          ) : null}
        </ConfirmDialog>
      ) : null}</Presence>
    )
  };
}
