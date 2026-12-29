import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from 'react';
import { Float } from './Float';
import { IconButton } from './IconButton';
import { piece, unseen } from './piece';
import { StepSide } from './steps';

/**
 * What was said, from the first words to the newest, in one column that scrolls, and at its foot what waits, what is asked and
 * the field. Out of sight of its end it offers the way back. One that `starts` has nothing said yet: its foot stands in the middle.
 */
export function Thread({ label, scroller, column, atEnd = true, starts, low, asks, over, foot, under, inert, onToEnd, onKeyDown, children }: {
  label?: string;
  /** The box that scrolls, and the column in it. */
  scroller?: Ref<HTMLDivElement>;
  column?: Ref<HTMLDivElement>;
  atEnd?: boolean;
  starts?: boolean;
  /** A short talk stands at the field, and the room over it is the past. */
  low?: boolean;
  /** A step in the foot waits for the person, so sending is not the main one. */
  asks?: boolean;
  /** Over its top, such as the search in it. */
  over?: ReactNode;
  foot?: ReactNode;
  /** What is said under the field, on the edge of its words. The field stands at one place with it and without. */
  under?: ReactNode;
  /** It only stands in for one that is still read. */
  inert?: boolean;
  onToEnd?(): void;
  onKeyDown?(event: KeyboardEvent): void;
  children?: ReactNode;
}) {
  return (
    <div className="p-thread p-low" {...piece('chat')} data-starts={starts || undefined} data-low={low || undefined} {...(inert ? { inert: true, 'aria-hidden': true } : {})} onKeyDown={onKeyDown}>
      {over}
      {starts ? null : (
        <div className="p-thread__view">
          <div ref={scroller} className="p-thread__scroll" {...(inert ? {} : { tabIndex: 0, role: 'region', 'aria-label': label })} data-at-end={atEnd}>
            <StepSide.Provider value="end"><div ref={column} className="p-thread__column">{children}</div></StepSide.Provider>
          </div>
          {onToEnd ? <Float at="end" shown={!atEnd} label="End of the chat"><IconButton icon="down" label="Go to the end" onPress={onToEnd} /></Float> : null}
        </div>
      )}
      <div className="p-thread__foot" data-asks={asks || undefined}><StepSide.Provider value="end"><div className="p-thread__column">{foot}<div className="p-thread__under">{under}</div></div></StepSide.Provider></div>
    </div>
  );
}

/** One thing in a thread. Out of sight it costs no layout. `aside`: it goes to an older version while old words are changed. */
export function ThreadBlock({ aside, children }: { aside?: boolean; children: ReactNode }) {
  return <div className="p-thread__block" {...piece('chat-block')} data-aside={aside || undefined} inert={aside || undefined}>{children}</div>;
}

/** What one person said and what came of it: `asked`, then the parts of the answer of `agent`, and its last row (`TurnEnd`). */
export function Turn({ id, asked, agent, end, onContextMenu, children }: { id?: string; asked?: ReactNode; agent?: string; end?: ReactNode; onContextMenu?: HTMLAttributes<HTMLElement>['onContextMenu']; children?: ReactNode }) {
  return (
    <article className="p-turn" data-run={id} onContextMenu={onContextMenu}>
      {asked}
      {agent ? <h3 {...unseen}>{agent}</h3> : null}
      {children}
      {end}
    </article>
  );
}

/**
 * The last row of a turn, at one place in every state: at its start what happens now, what went wrong, or what can be done with
 * the answer (`acts`), and at its end what the turn left, which never moves. What the row opens stands under it.
 */
export function TurnEnd({ last, now, acts, end, children }: {
  /** The newest turn shows what can be done with it. An older one shows it with the pointer or the focus. */
  last: boolean;
  now?: ReactNode;
  acts?: ReactNode;
  end?: ReactNode;
  /** More about it, and what its row opens. */
  children?: ReactNode;
}) {
  return (
    <div className="p-turnend" data-last={last || undefined} data-alone={(!last && !now && !end) || undefined}>
      <div className="p-turnend__row p-quiet">
        <div className="p-turnend__now p-low">{now ?? (acts ? <span className="p-turnend__acts">{acts}</span> : null)}</div>
        {end ? <div className="p-turnend__end">{end}</div> : null}
      </div>
      {children}
    </div>
  );
}

/** The newest lines that a step writes, at one height whatever arrives, filled from the top. Before the first it says that there are none. */
export function LiveLines({ text }: { text: string }) {
  return <div className="p-livelines" data-empty={!text.trim() || undefined}><div>{text.trimEnd().split('\n').slice(-5).join('\n') || 'No output yet'}</div></div>;
}
