/**
 * A piece of the interface that code or a test looks up where no role, name or reference tells it apart. A lookup never goes
 * by class: a class says how something looks, and a look changes without a word to the code that counted on it.
 */
export type Piece =
  | 'unseen'
  | 'app' | 'modal' | 'menu' | 'toast' | 'sheet-foot'
  | 'now' | 'now-title' | 'steps' | 'state'
  | 'chat' | 'chat-field' | 'request' | 'side-chat' | 'text-line' | 'chat-block'
  | 'list-row' | 'list-name'
  | 'review-file-head' | 'review-line' | 'review-line-number' | 'review-line-comment' | 'review-gap' | 'review-gap-label' | 'review-files' | 'review-file-name' | 'review-feedback'
  | 'comment-composer' | 'reply-field' | 'undo'
  | 'still' | 'log-stream' | 'log-message';

/** Marks an element as this piece. */
export const piece = (name: Piece) => ({ 'data-piece': name }) as const;
/** Finds any of these pieces. */
export const pieces = (...names: Piece[]) => names.map((name) => `[data-piece="${name}"]`).join(', ');

/** Words that only a screen reader says. */
export const unseen = { className: 'tm-visually-hidden', ...piece('unseen') } as const;
