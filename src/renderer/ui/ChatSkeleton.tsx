import { AttachmentComposerShell } from './AttachmentComposerShell';
import { Message, MessageContent } from './Message';
import { SendControl } from './SendControl';
import { Bone } from './Skeleton';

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
