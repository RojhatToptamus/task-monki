import { ArrowUp } from 'lucide-react';
import { Bone } from './Skeleton';

/**
 * A chat while it is read, in the chat's own frame: what was said as bones, and its field at its
 * place, waiting. `starts`: a new chat, which has only its field.
 */
export function ChatSkeleton({ placeholder, starts = false }: { placeholder: string; starts?: boolean }) {
  return (
    <div className="tm-chat" inert aria-hidden="true" data-new={starts ? '' : undefined}>
      <div className="tm-chat__scroll"><div className="tm-chat__thread">
        {[0, 1].map((turn) => (
          <div key={turn} className="tm-chat__block">
            <div className="tm-chat-me"><div className="tm-chat-me__text tm-unframed"><Bone size="long" /></div></div>
            <div className="tm-chat-said"><Bone /><Bone /><Bone size="medium" /></div>
          </div>
        ))}
      </div></div>
      <div className="tm-chat__dock"><div className="tm-chat__column"><div className="tm-chat-field">
        <textarea rows={1} disabled placeholder={placeholder} />
        <div className="tm-chat-tools">
          <span className="tm-chat-tool"><Bone size="short" /></span>
          <span className="tm-chat-tools__space" />
          <button type="button" className="tm-chat-send" aria-disabled="true"><ArrowUp size={16} aria-hidden="true" /></button>
        </div>
      </div></div></div>
    </div>
  );
}
