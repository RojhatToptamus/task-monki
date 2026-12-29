import type { ReactNode } from 'react';
import { saidParts } from '../../shared/quotedText';
import { ErrorDetail } from './Notice';
import { piece, unseen } from './piece';
import { Prose } from './Prose';
import { Quote } from './Quote';

/**
 * A person's words in a chat, at the right. `from` names who wrote them, where more than one person writes. Its files stand
 * over it, and under it what is still to say of its way (`state`) with the `steps` for that and the own words of what failed (`detail`), or what can be done with it. What
 * the words quote stands as a quote.
 */
export function Bubble({ id, from, files, state, detail, failed, steps, acts, reading, children }: {
  /** The message, by which its page finds it. */
  id?: string;
  from?: ReactNode;
  files?: ReactNode;
  state?: ReactNode;
  /** The words of the program that failed, for the person who wants them. */
  detail?: string | undefined;
  /** It never arrived, and a screen reader says so at once. */
  failed?: boolean;
  steps?: ReactNode;
  /** What can be done with it, which shows with the pointer or the focus. Its line stands from the first moment, also with nothing in it (`null`). */
  acts?: ReactNode;
  /** Its words are still read: they stand where they will be, and their ground comes with them. */
  reading?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="p-bubble" data-message={id} data-reading={reading || undefined}>
      <h3 {...(from ? { className: 'p-bubble__from' } : unseen)}>{from ?? 'You'}</h3>
      {files}
      {children ? <div className="p-bubble__words" {...piece('text-line')}>{typeof children === 'string' ? <PersonWords>{children}</PersonWords> : children}</div> : null}
      {state || acts !== undefined ? <div className="p-bubble__under p-quiet" data-said={state ? '' : undefined}>
        {state ? <><span data-failed={failed || undefined} role={failed ? 'alert' : 'status'}>{state}</span>{steps}</> : acts ? <span className="p-bubble__acts">{acts}</span> : null}
      </div> : null}
      {state && detail ? <ErrorDetail text={detail} /> : null}
    </div>
  );
}

/** A person's words as they were written, with what they quote as a quote. */
export function PersonWords({ children }: { children: string }) {
  const parts = saidParts(children);
  if (!parts.some((part) => part.quoted)) return children;
  return <div className="p-bubble__said">{parts.map((part, index) => (part.quoted ? <Quote key={index}><Prose text={part.text} /></Quote> : <p key={index}>{part.text}</p>))}</div>;
}
