import { memo, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { logLineKey, markerWord, type ApplicationLogLine } from '../model/applicationPreviewLogs';
import type { DiffLineKind } from '../model/diffEvidence';
import type { TokenLine } from '../model/syntaxHighlight';
import { Button } from './Button';
import { Float } from './Float';
import { IconButton } from './IconButton';
import { piece, pieces, unseen } from './piece';
import { PanelResizeHandle } from './resizeHandle';
import { useScrollStop } from './useScrollStop';
import { useSize } from './useSize';

/**
 * A line of code in its syntax colour: each run a span of its kind's class, the
 * text between them plain, and plain throughout until its runs arrive. A changed
 * line says so first, for a screen reader.
 */
export const SyntaxCode = memo(function SyntaxCode({ text, tokens, kind }: {
  text: string;
  tokens?: TokenLine;
  kind?: DiffLineKind;
}) {
  return (
    <code>
      {kind === 'addition' || kind === 'deletion' ? (
        <span {...unseen}>{kind === 'addition' ? 'Added: ' : 'Removed: '}</span>
      ) : null}
      {tokens?.length ? runs(text, tokens) : text || ' '}
    </code>
  );
});

function runs(text: string, tokens: TokenLine): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { from, to, kind } of tokens) {
    if (from > at) parts.push(text.slice(at, from));
    parts.push(<span key={from} className={`p-syn-${kind}`}>{text.slice(from, to)}</span>);
    at = to;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** What a program wrote. A long one scrolls inside it: `from="end"` opens at its end, where the end matters, and `fixed` keeps its height while it is read. With `whole` it is part of what a person reads: it shows to its end, and a wide line scrolls. Code to take along has a button that `copies` it. */
export function Code({ id, label, from = 'start', fixed, whole, copies, busy, children }: { id?: string; label?: string; from?: 'start' | 'end'; fixed?: boolean; whole?: boolean; copies?: string; busy?: boolean; children: ReactNode }) {
  const box = useRef<HTMLPreElement>(null);
  const stop = useScrollStop(box);
  useLayoutEffect(() => { if (from === 'end' && box.current) box.current.scrollTop = box.current.scrollHeight; }, [children, from]);
  return (
    <div className="p-code" data-copies={copies === undefined ? undefined : ''}>
      <pre ref={box} id={id} className="p-code__text" data-fixed={fixed || undefined} data-whole={whole || undefined} {...stop} {...(label ? { role: 'group', 'aria-label': label } : {})} aria-busy={busy || undefined}>{children}</pre>
      {copies === undefined ? null : <IconButton copies={copies} label={whole ? 'Copy code' : label ?? 'Copy command'} />}
    </div>
  );
}

/** One stream of a log: its lines, what is searched in them, and whether it follows what is written. */
export interface LogPane {
  key: string;
  /** Its name for a screen reader. */
  label: string;
  /** What stands over it beside other panes: its name, its state and its steps. */
  head?: { name: string; state?: ReactNode; steps?: ReactNode };
  lines: readonly ApplicationLogLine[];
  /** Each line says its source before its words. */
  lanes?: boolean;
  follow: boolean;
  onFollow(follow: boolean): void;
}

interface LogView {
  query?: string;
  /** The match that the person is at: the key of its line, and which one in it. */
  match?: { key: string; occurrence: number };
  /** Its beginning is gone. */
  cut?: string | undefined;
  /** It opens at the failure that this names, once there is output. */
  failure?: string | undefined;
  /** It is in view, so it can be scrolled. */
  active?: boolean;
}

/** The smallest pane that a seam leaves. */
const MIN_COLUMN = 160;
const MIN_ROW = 120;
/** Narrower than this, panes stand under each other. */
const STACK_BELOW: Record<number, number> = { 2: 560, 3: 900, 4: 640 };

/**
 * What programs write while they run: a stream that follows its end until the person scrolls away, or up to four beside each
 * other with seams that a person moves. A line that says what happened to a program stands in the middle. `empty` stands for lines.
 */
export function Log({ panes, empty, ...view }: { panes: readonly LogPane[]; empty?: ReactNode } & LogView) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  const count = panes.length;
  const stacked = count > 1 && Boolean(size) && size!.width < STACK_BELOW[count]!;
  // Sizes belong to one set of panes; others start equal.
  const key = count > 1 ? panes.map((pane) => pane.key).join('\0') : '';
  const columnCount = count === 4 ? 2 : count;
  const [split, setSplit] = useState<{ key: string; columns?: number[]; row?: number }>();
  const columns = (split?.key === key && split.columns) || Array.from({ length: columnCount }, () => 1 / columnCount);
  const row = (split?.key === key && split.row) || 0.5;
  const beside = count > 1 && !stacked;
  return (
    <div ref={box} className="p-log" data-panes={stacked ? 'stacked' : count} style={beside ? {
      gridTemplateColumns: columns.map((share) => `minmax(0, ${share}fr)`).join(' '),
      ...(count === 4 ? { gridTemplateRows: `minmax(0, ${row}fr) minmax(0, ${1 - row}fr)` } : {})
    } : undefined}>
      {panes.map(({ key: name, ...pane }, index) => <Stream key={name} {...pane} {...view} empty={index ? undefined : empty} />)}
      {beside && size ? columns.slice(0, -1).map((share, seam) => {
        const before = columns.slice(0, seam).reduce((sum, one) => sum + one, 0);
        const pair = share + columns[seam + 1]!;
        const at = (before + share) * size.width;
        return (
          <PanelResizeHandle key={seam} className="p-log__seam" style={{ left: at }} value={at}
            label={count === 4 ? 'Resize log columns' : `Resize ${panes[seam]!.head?.name} and ${panes[seam + 1]!.head?.name} panes`}
            min={Math.min(at, before * size.width + MIN_COLUMN)} max={Math.max(at, (before + pair) * size.width - MIN_COLUMN)} defaultValue={(before + pair / 2) * size.width}
            onChange={(value) => setSplit({ key, row, columns: columns.map((one, index) => (index === seam ? value / size.width - before : index === seam + 1 ? before + pair - value / size.width : one)) })}
            onReset={() => setSplit({ key, row })} />
        );
      }) : null}
      {beside && size && count === 4 ? (
        <PanelResizeHandle className="p-log__seam" orientation="horizontal" style={{ top: row * size.height }} label="Resize log rows" value={row * size.height}
          min={Math.min(row * size.height, MIN_ROW)} max={Math.max(row * size.height, size.height - MIN_ROW)} defaultValue={size.height / 2}
          onChange={(value) => setSplit({ key, columns, row: value / size.height })} onReset={() => setSplit({ key, columns })} />
      ) : null}
      {empty && !count ? <p className="p-log__empty">{empty}</p> : null}
    </div>
  );
}

function Stream({ label, head, lines, lanes, follow, onFollow, query = '', match, cut, failure, active = true, empty }: Omit<LogPane, 'key'> & LogView & { empty: ReactNode }) {
  const stream = useRef<HTMLDivElement>(null);
  // A line about a program keeps the place at which it was observed, so the last one is not always the newest.
  const latest = lines.reduce((max, line) => Math.max(max, line.id), 0);
  const lastSeen = useRef(latest);
  const [, seen] = useReducer((value: number) => value + 1, 0);
  const jumped = useRef<string | undefined>(undefined);
  const movedTo = useRef<number | undefined>(undefined);
  const following = useRef(follow);
  following.current = follow;
  const fresh = follow ? 0 : lines.filter((line) => line.id > lastSeen.current).length;
  const matchKey = match ? `${match.key}#${match.occurrence}` : undefined;
  useLayoutEffect(() => {
    if (!active || !stream.current || !follow) return;
    stream.current.scrollTop = stream.current.scrollHeight;
    lastSeen.current = latest;
  }, [latest, follow, active, lines]);
  useLayoutEffect(() => {
    const found = active && match ? stream.current?.querySelector<HTMLElement>('[data-current-match="true"]') : undefined;
    if (found) reveal(found);
  }, [matchKey, active]);
  useLayoutEffect(() => {
    // An empty stream is already at its failure, and its first read may still run: it waits for output.
    if (!active || !failure || jumped.current === failure || !lines.some((line) => !line.marker)) return;
    const failed = stream.current?.querySelector<HTMLElement>('[data-failure="true"]');
    if (!failed) return;
    reveal(failed);
    jumped.current = failure;
  }, [failure, lines, active]);
  function reveal(element: HTMLElement) {
    // Only the stream scrolls: scrollIntoView would also move the page around it.
    const node = stream.current!;
    const before = node.scrollTop;
    const top = element.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop;
    node.scrollTop = Math.max(0, top - node.clientHeight / 2 + element.offsetHeight / 2);
    // This is not the person's wish to follow the end again.
    if (node.scrollTop !== before) movedTo.current = node.scrollTop;
    // What was there when the view moved to it is not new.
    if (lastSeen.current !== latest) {
      lastSeen.current = latest;
      seen();
    }
  }
  function changeFollow(value: boolean) {
    if (!value && following.current) lastSeen.current = latest;
    onFollow(value);
  }
  return (
    <section className="p-log__pane" aria-label={head ? `${head.name} log pane` : 'Combined log pane'}>
      {head ? <header className="p-log__head p-quiet p-tight"><span className="p-log__name">{head.name}</span>{head.state}{head.steps}</header> : null}
      <div className="p-log__room">
        <div ref={stream} {...piece('log-stream')} className="p-log__stream" data-lanes={lanes || undefined} role="region" aria-label={`${label} logs`} tabIndex={0}
          style={lanes ? { '--p-lane': `${Math.min(16, Math.max(4, ...lines.map((line) => (line.marker ? 0 : line.source.length))))}ch` } as CSSProperties : undefined}
          onCopy={(event) => {
            const copied = copiedLines(event.currentTarget);
            if (!copied) return;
            event.preventDefault();
            event.clipboardData.setData('text/plain', copied);
          }}
          onScroll={(event) => {
            const node = event.currentTarget;
            const moved = movedTo.current;
            movedTo.current = undefined;
            if (moved !== undefined && Math.abs(node.scrollTop - moved) < 1) return;
            const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight <= 30;
            if (atEnd !== following.current) changeFollow(atEnd);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'End' && event.key !== 'Home') return;
            event.preventDefault();
            if (event.key === 'End') onFollow(true);
            else changeFollow(false);
            event.currentTarget.scrollTop = event.key === 'End' ? event.currentTarget.scrollHeight : 0;
          }}>
          {cut ? <p className="p-log__mark"><span>{cut}</span></p> : null}
          {lines.map((line) => <LogRow key={logLineKey(line)} line={line} lane={Boolean(lanes)} query={query} current={match?.key === logLineKey(line) ? match.occurrence : undefined} />)}
          {empty ? <p className="p-log__empty">{empty}</p> : null}
        </div>
        {fresh > 0 ? <Float label="New lines" at="end"><Button icon="down" onPress={() => onFollow(true)}>{`${fresh} new ${fresh === 1 ? 'line' : 'lines'}`}</Button></Float> : null}
      </div>
    </section>
  );
}

function LogRow({ line, lane, query, current }: { line: ApplicationLogLine; lane: boolean; query: string; current: number | undefined }) {
  if (line.marker) {
    const [name, space, word, detail] = marked([line.text, ' ', markerWord(line.marker), line.detail ? `, ${line.detail}` : ''], query, current);
    return <div className="p-log__mark" data-failure={line.marker === 'failed' || undefined} data-log-source={line.source}><span>{name}{space}<b data-state={line.marker}>{word}</b>{detail}</span></div>;
  }
  return (
    <div className="p-log__line" data-log-source={line.source}>
      {lane ? <span className="p-log__lane" title={line.source}>{line.source}</span> : null}
      <span className="p-log__words" {...piece('log-message')}>{marked([line.text.replaceAll('[REDACTED]', '[redacted]')], query, current)[0]}</span>
    </div>
  );
}

/** Marks each place of the query in a line. A line is searched as one text, so a place can go on from one part of it to the next. */
function marked(parts: string[], query: string, current: number | undefined): ReactNode[][] {
  const needle = query.toLowerCase();
  const text = parts.join('').toLowerCase();
  const places: number[] = [];
  if (needle) for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) places.push(at);
  let end = 0;
  return parts.map((part) => {
    const start = end;
    end += part.length;
    const nodes: ReactNode[] = [];
    let done = 0;
    places.forEach((place, occurrence) => {
      const from = Math.max(place, start) - start;
      const to = Math.min(place + needle.length, end) - start;
      if (from >= to) return;
      nodes.push(part.slice(done, from), <mark key={`${occurrence}:${from}`} data-current-match={occurrence === current || undefined}>{part.slice(from, to)}</mark>);
      done = to;
    });
    nodes.push(part.slice(done));
    return nodes;
  });
}

/** What the person selected, each line with its source before it. */
function copiedLines(stream: HTMLElement): string | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  const copied: string[] = [];
  for (const row of stream.querySelectorAll<HTMLElement>('[data-log-source]')) {
    const words = row.querySelector(pieces('log-message')) ?? row;
    if (!range.intersectsNode(words)) continue;
    const part = document.createRange();
    part.selectNodeContents(words);
    if (words.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
    if (words.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
    copied.push(`[${row.dataset.logSource}] ${part.toString()}`);
  }
  return copied.join('\n') || undefined;
}
