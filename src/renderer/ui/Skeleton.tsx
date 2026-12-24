import type { ReactNode } from 'react';
import { AttachmentComposerShell } from './AttachmentComposerShell';
import { usePending } from './pending';
import { SendControl } from './SendControl';
import { Message, MessageContent } from './Message';

/**
 * One bone of a skeleton (DESIGN.md §6.6), always hidden from assistive technology: a line of the
 * text it stands in, at that text's own height (`size` short, medium or long; the whole line without one).
 */
export function Bone({ size }: { size?: 'short' | 'medium' | 'long' }) {
  return <span className="tm-bone" data-size={size} aria-hidden="true" />;
}

/**
 * A region read for the first time: its own layout with bones where its content goes, shown only
 * once the read has lasted `--motion-wait`, and one polite "Loading". The region sets `aria-busy`
 * and hides the skeleton's parts; what it renders here is the real component's structure.
 */
export function Skeleton({ children }: { children: ReactNode }) {
  const shown = usePending(true, { hold: false });
  return <>
    <span className="tm-visually-hidden" role="status">{shown ? 'Loading' : ''}</span>
    {shown ? children : null}
  </>;
}

/** A conversation's exchanges, in the shared message anatomy: the person's words, then the answer. */
export function ConversationSkeleton() {
  return <>
    {[0, 1].map((exchange) => (
      <div key={exchange} className="tm-turn" aria-hidden="true">
        <Message from="user"><MessageContent user><Bone size="long" /></MessageContent></Message>
        <Message from="agent"><MessageContent><Bone /><Bone /><Bone size="medium" /></MessageContent></Message>
      </div>
    ))}
  </>;
}

/**
 * The shared composer, empty, with its surface's own class and field class: its field and toolbar at
 * their own heights, and its send control waiting.
 */
export function ComposerSkeleton({ className, field = 'tm-composer__input' }: { className?: string; field?: string }) {
  return <AttachmentComposerShell className={className} toolbarAction={<SendControl state="send" label="Send" disabled />}>
    <div className={field} />
  </AttachmentComposerShell>;
}

/** A list rail's rows (`.tm-listrail__item`): a title and a meta line each. */
export function ListRailRowsSkeleton() {
  return <>
    {(['long', 'medium', 'long', 'medium'] as const).map((size, index) => (
      <span key={index} className="tm-listrail__item" aria-hidden="true">
        <span className="tm-listrail__item-title"><Bone size={size} /></span>
        <span className="tm-listrail__item-meta"><Bone size="short" /></span>
      </span>
    ))}
  </>;
}
