import type { ReactNode } from 'react';
import { piece, unseen } from './piece';

/**
 * A person's words in a chat, at the right. `from` names who wrote them, where more than one person writes. Its files stand
 * over it, and under it what is still to say of its way (`state`) with the `steps` for that, or what can be done with it.
 */
export function Bubble({ id, from, files, state, failed, steps, acts, reading, children }: {
  /** The message, by which its page finds it. */
  id?: string;
  from?: string | undefined;
  files?: ReactNode;
  state?: ReactNode;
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
      {children ? <div className="p-bubble__words" {...piece('text-line')}>{children}</div> : null}
      {state || acts !== undefined ? <div className="p-bubble__under p-quiet" data-said={state ? '' : undefined}>
        {state ? <><span data-failed={failed || undefined} role={failed ? 'alert' : 'status'}>{state}</span>{steps}</> : acts ? <span className="p-bubble__acts">{acts}</span> : null}
      </div> : null}
    </div>
  );
}
