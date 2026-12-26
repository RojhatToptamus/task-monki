import { type ReactNode } from 'react';
import { Avatar } from '../parts/Avatar';
import { StateWord } from '../parts/State';

/** A state word's ink: the step the reader owes, under way, failed, done, or a quiet fact. */
export type ThreadTone = 'action' | 'info' | 'error' | 'success' | 'quiet';

/**
 * A person's words in a Runner task, a request or a note, read as Review reads a thread: their
 * mark, their name and when, the state in ink at the head's end and the row's menu after it, then
 * the words and what goes with them. `who` is "You" for the reader; the mark keeps their initials.
 */
export function ThreadRow({ who, mark, time, state, menu, muted = false, busy = false, children }: {
  who: string;
  /** The name the mark is drawn from, the person's own even when the row says "You". */
  mark: string;
  /** When it was written, or "Left the team" for an author no longer in it. */
  time: string;
  state?: { text: ReactNode; tone?: ThreadTone };
  /** The row's actions, a compact menu at the head's end. */
  menu?: ReactNode;
  /** A settled row, such as a done note, reads in muted ink. */
  muted?: boolean;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <li className={`tm-thread${muted ? ' tm-thread--muted' : ''}`} aria-busy={busy || undefined}>
      <Avatar name={mark} />
      <div className="tm-thread__head">
        <span className="tm-thread__who">{who}</span>
        <span className="tm-thread__time">{time}</span>
        {state ? <StateWord tone={state.tone === 'quiet' ? undefined : state.tone}>{state.text}</StateWord> : null}
        {menu ? <span className="tm-thread__menu">{menu}</span> : null}
      </div>
      <div className="tm-thread__body">{children}</div>
    </li>
  );
}

/** A thread's words as written: the prose line, line breaks kept. */
export function ThreadText({ children }: { children: ReactNode }) {
  return <p className="tm-thread__text">{children}</p>;
}
