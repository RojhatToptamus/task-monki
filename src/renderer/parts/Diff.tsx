import { memo, useId, useMemo, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import { diffLineCode, type DiffLine as Line } from '../model/diffEvidence';
import type { TokenLine } from '../model/syntaxHighlight';
import { Avatar } from './Avatar';
import { SyntaxCode } from './Code';
import { DisclosureChevron } from './Disclosure';
import { Icon } from './Icon';
import { piece, unseen } from './piece';
import { sends } from './sends';
import { Tooltip } from './Tooltip';
import { useDiffSyntax } from './useSyntaxLines';

/** Shared line presentation for Evidence and configuration review. */
export function DiffLines({ lines, path, onOpenPathMenu }: {
  lines: Line[];
  path?: string;
  onOpenPathMenu?(relativePath: string, event: MouseEvent, line?: number): void;
}) {
  return <div className="p-difflines">
    {lines.filter(line => line.kind !== 'meta').map((line, index) => line.kind === 'hunk'
      ? <DiffHunkRow key={index} line={line} />
      : <DiffLineRow key={index} line={line} path={path} onOpenPathMenu={onOpenPathMenu} />)}
  </div>;
}

function DiffHunkRow({ line }: { line: Line }) {
  return (
    <div className="p-diffhunk">
      <code>{line.content}</code>
    </div>
  );
}

function DiffLineRow({
  line,
  path,
  onOpenPathMenu
}: {
  line: Line;
  path?: string;
  onOpenPathMenu?(relativePath: string, event: MouseEvent, line?: number): void;
}) {
  const code = diffLineCode(line);
  const targetLine = line.newLine ?? line.oldLine;
  return (
    <div
      className={`p-diffline p-diffline--${line.kind}`}
      onContextMenu={(event) => path && onOpenPathMenu?.(path, event, targetLine)}
    >
      <span className="p-diffline__num">{line.oldLine ?? ''}</span>
      <span className="p-diffline__num">{line.newLine ?? ''}</span>
      <span className="p-diffline__marker" aria-hidden="true">
        {line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '−' : ''}
      </span>
      <code>
        {line.kind === 'addition' || line.kind === 'deletion' ? (
          <span className="p-diffline__change p-visually-hidden">
            {line.kind === 'addition' ? 'Added: ' : 'Removed: '}
          </span>
        ) : null}
        {code || ' '}
      </code>
    </div>
  );
}

/** Lines added and removed, in the verified and blocked inks; a change with neither reads +0. */
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="p-diffstat">
      {additions || !deletions ? <span className="p-diffstat__added">+{additions}</span> : null}
      {deletions ? <span className="p-diffstat__removed">−{deletions}</span> : null}
    </span>
  );
}

/**
 * The changed lines of one file under its name, the same in a chat and in a review. What is said about the lines stands under
 * them as a band. With `onOpen` its name opens and closes them. Where its place has named the file it has a `label` in place of
 * the `path`.
 */
export function Diff({ path = '', label = path, additions = 0, deletions = 0, steps, open = true, onOpen, lines, children }: { path?: string; label?: string; additions?: number; deletions?: number; steps?: ReactNode; open?: boolean; onOpen?(press: HTMLElement): void; lines: Line[]; children?: ReactNode }) {
  const id = useId();
  const name = path.slice(path.lastIndexOf('/') + 1);
  const words = <span className="p-diff__path" title={path}><span>{path.slice(0, -name.length)}</span>{name}</span>;
  return (
    <section className="p-diff" aria-label={label} data-open={open || undefined}>
      {path ? <header className="p-diff__head p-quiet">
        {onOpen ? <button type="button" className="p-diff__press" aria-expanded={open} aria-controls={id} onClick={(event) => onOpen(event.currentTarget)}><DisclosureChevron />{words}</button> : words}
        <DiffStat additions={additions} deletions={deletions} />{steps}
      </header> : null}
      <div id={id} hidden={!open}>{open ? <FileLines path={path} lines={lines} /> : null}{open && children ? <div className="p-diff__band">{children}</div> : null}</div>
    </section>
  );
}

function FileLines({ path, lines: all }: { path: string; lines: Line[] }) {
  const lines = useMemo(() => all.filter((line) => line.kind !== 'meta'), [all]);
  const tokens = useDiffSyntax(path, lines);
  if (!lines.length) return <p className="p-diff__none">No lines to show</p>;
  return (
    <div className="p-diff__lines" tabIndex={0} role="group" aria-label={`Changes in ${path}`}>
      {lines.map((line, index) => (line.kind === 'hunk'
        ? (index ? <div key={index} className="p-diff__gap" aria-hidden="true" /> : null)
        : <PlainLine key={index} line={line} tokens={tokens[index]} />))}
    </div>
  );
}

const PlainLine = memo(function PlainLine({ line, tokens }: { line: Line; tokens: TokenLine | undefined }) {
  return (
    <div className="p-diff__line" data-kind={line.kind}>
      <span>{line.oldLine ?? ''}</span>
      <span>{line.newLine ?? ''}</span>
      <span aria-hidden="true">{line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '−' : ''}</span>
      <SyntaxCode text={diffLineCode(line)} {...(tokens ? { tokens } : {})} kind={line.kind} />
    </div>
  );
});

/** The files of a change in the order in which they are read. `numbers` is as wide as their largest line number needs, the same for all, so their code starts on one line. */
export function DiffFiles({ numbers, children }: { numbers: number; children: ReactNode }) {
  return <div className="p-files" style={{ '--p-numbers': `${numbers}px` } as CSSProperties}>{children}</div>;
}

/**
 * One file of a change. Its head stays in view while its lines pass, and opens and closes them. Closed, it keeps what is said
 * about it as `rest`. Without a `path` it is only the frame of what belongs to no file.
 */
export function DiffFile({ id, label, path, state, from, sign, notes, additions = 0, deletions = 0, steps, open = true, onOpen, full, hidden, rest, onContextMenu, children }: {
  id?: string;
  label?: string;
  path?: string;
  /** What happened to it, which its sign shows. */
  state?: string | undefined;
  /** Where it was before. */
  from?: string | undefined;
  sign?: ReactNode;
  /** What a person must know about it, on its head. */
  notes?: ReactNode;
  additions?: number;
  deletions?: number;
  steps?: ReactNode;
  open?: boolean;
  /** `all`: every file with it. */
  onOpen?(all: boolean): void;
  /** It fills the page. */
  full?: boolean | undefined;
  hidden?: boolean | undefined;
  rest?: ReactNode;
  onContextMenu?(event: MouseEvent): void;
  children?: ReactNode;
}) {
  const at = path ? path.lastIndexOf('/') + 1 : 0;
  return (
    <section className="p-file" data-file-id={id} data-open={open || undefined} data-expanded={full ? '' : undefined} hidden={hidden} aria-label={label ?? path}>
      {path ? (
        <header className="p-file__head p-quiet p-tight" {...piece('review-file-head')} onContextMenu={onContextMenu}>
          <Tooltip label={open ? 'Collapse' : 'Expand'} shortcut="⌥ all files">
            <button type="button" className="p-file__press" aria-expanded={open} aria-label={[`${open ? 'Collapse' : 'Expand'} ${path}`, state].filter(Boolean).join(', ')} onClick={(event) => onOpen?.(event.altKey)}>
              <DisclosureChevron />{sign}
              <span className="p-file__path"><span>{path.slice(0, at)}</span><span>{path.slice(at)}</span></span>
            </button>
          </Tooltip>
          {from ? <span className="p-file__from">from <code>{from}</code></span> : null}
          <span className="p-file__notes">{notes}<DiffStat additions={additions} deletions={deletions} /></span>
          {steps}
        </header>
      ) : null}
      {open ? children : rest ? <div className="p-file__rest">{rest}</div> : null}
    </section>
  );
}

/** Lines of a file that belong together, under what they are: a name, a few `words` about them, or the `symbol` they stand in. */
export function DiffBlock({ name, words, symbol, children }: { name?: string | undefined; words?: string | undefined; symbol?: string | undefined; children: ReactNode }) {
  return (
    <div className="p-lines">
      {name ? <div className="p-lines__name">{name}</div> : null}
      {words || symbol ? <div className="p-lines__words">{words ? <span>{words}</span> : null}{symbol ? <code>{symbol}</code> : null}</div> : null}
      {children}
    </div>
  );
}

/**
 * A line of a file, and what is said about it under it. Its number is the old side's where it was removed, and with `onComment`
 * the way to write about it: a press, or a pull over more numbers.
 */
export const DiffLine = memo(function DiffLine({ line, place, plain, tokens, chosen, marked, onComment, onNumberPress, onNumberEnter, onContextMenu, children }: {
  line: Line;
  /** By which it is found. */
  place?: string | undefined;
  /** A new file is read as it is: that all of it was added stands on its head. */
  plain?: boolean | undefined;
  tokens?: TokenLine | undefined;
  /** Among the lines that a comment is about. */
  chosen?: boolean;
  /** Among the lines that the last move was for. */
  marked?: boolean;
  onComment?: (() => void) | undefined;
  onNumberPress?: ((event: PointerEvent<HTMLElement>) => void) | undefined;
  onNumberEnter?: (() => void) | undefined;
  onContextMenu?: ((event: MouseEvent) => void) | undefined;
  children?: ReactNode;
}) {
  const removed = line.kind === 'deletion';
  const number = removed ? line.oldLine : line.newLine;
  const kind = plain ? 'context' : line.kind;
  return (
    <div className="p-at" {...piece('review-line')}>
      <div className="p-codeline" data-kind={kind} data-line-anchor={place} data-chosen={chosen || undefined} data-marked={marked ? '' : undefined} onContextMenu={onContextMenu}>
        <span className="p-codeline__number" {...piece('review-line-number')} onPointerDown={onComment ? onNumberPress : undefined} onPointerEnter={onNumberEnter}>
          {/* A pointer writes with the press on the number. This is for the keyboard. */}
          {onComment ? (
            <button type="button" className="p-codeline__comment" {...piece('review-line-comment')} aria-label={`Comment on ${removed ? 'removed ' : ''}line ${number}`}
              onClick={(event) => { if (event.detail === 0) onComment(); }}><Icon name="plus" size={12} /></button>
          ) : null}
          {number ?? ''}
        </span>
        <span className="p-codeline__sign" aria-hidden="true">{kind === 'addition' ? '+' : removed ? '−' : ''}</span>
        <SyntaxCode text={diffLineCode(line)} {...(tokens ? { tokens } : {})} kind={kind} />
      </div>
      {children}
    </div>
  );
});

/** Lines of a file that do not show: how many, or which, and what they stand in. Where they can come back it is a press, with `steps` before it for a few at a time. `end`: the step of the change under it, which shows with the pointer or the focus. */
export function DiffGap({ words, heading, label, steps, end, onPress }: { words?: string | undefined; heading?: string | undefined; label?: string; steps?: ReactNode; end?: ReactNode; onPress?(event: MouseEvent<HTMLElement>): void }) {
  const content = <>{words ? <span>{words}</span> : null}{heading ? <code>{heading}</code> : null}</>;
  return (
    <div className="p-gap" {...piece('review-gap')}>
      {onPress ? <><span className="p-gap__steps p-quiet p-tight">{steps}</span><button type="button" className="p-gap__words" {...piece('review-gap-label')} aria-label={label} onClick={onPress}>{content}</button></>
        : <div className="p-gap__words">{content}</div>}
      {end ? <span className="p-gap__end p-quiet p-tight">{end}</span> : null}
    </div>
  );
}

/**
 * What is said about the lines over it, across the file, its words on the line of the code. `folded`, it is one row, which opens
 * with `onPress`. It takes the keys as a whole, so it keeps them when it folds.
 */
export function DiffBand({ ref, and, label, folded, current, earlier, end, onPress, onFocus, onSubmit, children }: {
  ref?: Ref<HTMLElement>;
  /** By which its page finds it. */
  and?: Readonly<Record<`data-${string}`, string>>;
  label?: string;
  folded?: boolean;
  /** The one that the keys act on. */
  current?: boolean;
  /** About code that has changed since. */
  earlier?: boolean;
  /** The way back of a folded one. */
  end?: ReactNode;
  onPress?(): void;
  onFocus?(): void;
  /** It is written now. */
  onSubmit?(): void;
  children: ReactNode;
}) {
  const props = {
    ...and, className: folded ? 'p-band p-quiet p-tight' : 'p-band', 'data-folded': folded || undefined, 'data-press': onPress ? '' : undefined, 'data-current': current || undefined, 'data-earlier': earlier || undefined,
    tabIndex: -1, 'aria-label': label, onFocus
  } as const;
  if (onSubmit) return <form {...props} {...piece('comment-composer')} ref={ref as Ref<HTMLFormElement>} onSubmit={sends(onSubmit)}>{children}</form>;
  return (
    <article {...props} ref={ref}>
      {onPress ? <button type="button" className="p-band__press" aria-expanded={false} onClick={onPress}>{children}</button> : children}
      {end ? <span className="p-band__end">{end}</span> : null}
    </article>
  );
}

/** What one person or agent said, in a band of a file or in a list: whose it is before the line of the words, a head with facts and its steps, and the words. */
export function DiffSaid({ ref, who, head, steps, children }: {
  ref?: Ref<HTMLDivElement> | undefined;
  /** Of a person. An account that is not known has no name. */
  who?: { name: string | undefined };
  head?: ReactNode;
  steps?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div ref={ref} className="p-said">
      {who ? <span className="p-said__who"><Avatar name={who.name} /></span> : null}
      {head || steps ? <header className="p-said__head p-quiet p-tight">{head}{steps ? <span className="p-said__steps">{steps}</span> : null}</header> : null}
      {children}
    </div>
  );
}

/** Lines that somebody suggests, under the ones they would replace. */
export function DiffSuggestion({ lines, replaced = [] }: { lines: readonly string[]; replaced?: readonly string[] | undefined }) {
  const row = (line: string, index: number, added: boolean) => (
    <div key={`${added}:${index}`} data-kind={added ? 'addition' : 'deletion'}><span aria-hidden="true">{added ? '+' : '−'}</span><code><span {...unseen}>{added ? 'Added: ' : 'Removed: '}</span>{line || ' '}</code></div>
  );
  return (
    <figure className="p-suggestion">
      <figcaption>Suggested change</figcaption>
      <div>{replaced.map((line, index) => row(line, index, false))}{lines.map((line, index) => row(line, index, true))}</div>
    </figure>
  );
}
