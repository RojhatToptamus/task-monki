import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { DiffLineKind } from '../model/diffEvidence';
import type { TokenLine } from '../model/syntaxHighlight';
import { IconButton } from './IconButton';
import { unseen } from './piece';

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
    parts.push(<span key={from} className={`tm-syn-${kind}`}>{text.slice(from, to)}</span>);
    at = to;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** What a program wrote. A long one scrolls inside it: `from="end"` opens at its end, where the end matters, and `fixed` keeps its height while it is read. A command to run has a button that `copies` it. */
export function Code({ id, label, from = 'start', fixed, copies, busy, children }: { id?: string; label?: string; from?: 'start' | 'end'; fixed?: boolean; copies?: string; busy?: boolean; children: ReactNode }) {
  const box = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => { if (from === 'end' && box.current) box.current.scrollTop = box.current.scrollHeight; }, [children, from]);
  return (
    <div className="p-code" data-copies={copies === undefined ? undefined : ''}>
      <pre ref={box} id={id} className="p-code__text" data-fixed={fixed || undefined} {...(copies === undefined ? { tabIndex: 0 } : {})} aria-label={label} aria-busy={busy || undefined}>{children}</pre>
      {copies === undefined ? null : <IconButton copies={copies} label={label ?? 'Copy command'} />}
    </div>
  );
}
