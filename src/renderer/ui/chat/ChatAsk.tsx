import { useId, type ReactNode, type Ref } from 'react';
import { Mark } from '../../parts/Mark';
import { piece } from '../../parts/piece';

/**
 * What waits for the person above the message field: what is asked, what they need for the answer, and
 * the steps in `ChatAskSteps` at the end. An agent's request and a proposal are both drawn by this one.
 */
export function ChatAsk({ title, children, ref, ...rest }: {
  title: ReactNode;
  children: ReactNode;
  ref?: Ref<HTMLElement>;
  id?: string;
  /** Said when it appears, where nothing else says it. */
  role?: 'status';
  'data-kind'?: string;
}) {
  const heading = useId();
  return (
    <section ref={ref} className="tm-chat-request" {...piece('request')} aria-labelledby={heading} {...rest}>
      <h2 id={heading}><Mark work="waiting" />{title}</h2>
      {children}
    </section>
  );
}

/** The answers at the end of the card, the main one last. `lead` stands at the other side. */
export function ChatAskSteps({ lead, children }: { lead?: ReactNode; children: ReactNode }) {
  return <div className="tm-chat-request__acts">{lead}<span className="tm-chat-tools__space" />{children}</div>;
}
