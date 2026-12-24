import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, CircleCheck, ExternalLink } from 'lucide-react';
import { remoteProviderName, type RemoteWorkComment } from '../../shared/contracts';
import { commentParts, discussionAuthor, discussionCommentText, discussionSummary, reviewVerdictWords, type DiscussionView, type ReplyDraft } from '../model/pullRequestFeedback';
import { discussionStateWord } from '../model/reviewRounds';
import { formatShortAge } from '../model/timeAgo';
import { Avatar } from './Avatar';
import { DisclosureChevron } from './DisclosureChevron';
import { MessageMarkdown } from './MessageMarkdown';
import { AnswerState, RequestItemAnswer, type ItemAnswer } from './ReviewRound';
import { SUBMIT_SHORTCUT, Tooltip } from './Tooltip';
import { AgentMark } from './UiIcons';
import { useClampOverflow } from './useClampOverflow';
import { ActionButton, ActionError, useAction } from './useAction';
import type { ReviewHold } from '../model/reviewRounds';

/** Replies shown before the rest fold behind a count. */
const REPLIES_SHOWN = 3;

/** Answering a discussion where it is read: the reply row under it. */
interface DiscussionReply {
  /** What the person typed and did not post. */
  text?: string;
  /** The agent answered it: where the person's reply starts. */
  draft?: ReplyDraft;
  /** Who replies: the person's account on the platform. */
  viewer?: string;
  onTextChange(text: string | undefined): void;
  /**
   * Posts the reply, resolving the thread when asked; rejects with the
   * platform's reason. A reply that landed while resolving failed says so in
   * what it returns.
   */
  onPost(body: string, resolve: boolean): Promise<string | undefined>;
}

/**
 * A discussion from the pull request where it belongs in the diff: a band of
 * the file under the line it is about, each comment under its author with their
 * mark in the gutter, its state on the platform, and a reply row under the
 * conversation. Add to request puts it in what the agent receives; nothing goes
 * unless added. Once the agent answered it, its state is the answer, quoted for
 * the person alone above the reply row. A resolved thread, or a remark that asks
 * for nothing, folds to one line that opens it.
 */
export function ReviewDiscussionThread({ discussion, answer, location, about, folded: foldedByDefault, focused, inRequest, onFocus, onToggleInclude, onAsk, reply, onResolve, codeLines, held }: {
  discussion: DiscussionView;
  /** The agent's answer to it, while nothing was said on it since. */
  answer?: ItemAnswer;
  /** Its file and lines, above the files where no row says it. */
  location?: string;
  /** Its lines in words on its head, where its place does not say them: "Line 12", "Lines 4–9". */
  about?: string;
  /** It starts as one line. */
  folded: boolean;
  focused: boolean;
  inRequest: boolean;
  onFocus(): void;
  onToggleInclude?(discussionId: string): void;
  /** Opens Ask about it. */
  onAsk?(): void;
  /** Answering it on the platform, while the pull request is open. */
  reply?: DiscussionReply;
  /** Resolves the thread, or reopens it; rejects with the platform's reason. */
  onResolve?(resolved: boolean): Promise<void>;
  /** The code on the thread's side between two lines, when the diff shows them: what a suggestion replaces. */
  codeLines?(start: number, end: number): string[] | undefined;
  /** Why replying and resolving wait, such as the task's runner being offline: they keep their place, held. */
  held?: ReviewHold;
}) {
  const [opened, setOpened] = useState(false);
  const [repliesOpen, setRepliesOpen] = useState(false);
  // Folded or open, the thread is one element, so keyboard focus survives it folding when resolved.
  const rootRef = useRef<HTMLElement>(null);
  // A control that goes away when pressed hands the keys to the thread, where N and R work.
  const keepKeys = () => rootRef.current?.focus({ preventScroll: true });
  const resolution = useAction();
  // A reply that landed while resolving it did not: said where resolving's failure is.
  const [warning, setWarning] = useState<string>();
  const resolve = (resolved: boolean) => void resolution.run(async () => {
    setWarning(undefined);
    await onResolve?.(resolved);
    // The check folds away with the thread.
    keepKeys();
  });
  const platform = remoteProviderName(discussion.provider);
  const author = discussionAuthor(discussion) ?? 'Unknown';
  const state = discussionStateWord(discussion);
  // What happened on the platform since outranks the agent's answer: resolved, or the person replied there.
  const answered = answer && !discussion.resolved && !discussion.replied ? answer : undefined;
  const verdict = discussion.kind === 'REVIEW' ? reviewVerdictWords(discussion.reviewState) : undefined;
  const openLink = discussion.url ? (
    <Tooltip label={`Open on ${platform}`}>
      <a className="tm-iconbtn tm-review__mini" href={discussion.url} target="_blank" rel="noreferrer" aria-label={`Open on ${platform}`}>
        <ExternalLink size={13} aria-hidden="true" />
      </a>
    </Tooltip>
  ) : null;

  if (foldedByDefault && !opened && !inRequest) {
    return (
      <article ref={rootRef} className="tm-review-thread tm-review-thread--folded tm-review-thread--discussion" data-discussion-id={discussion.id}
        tabIndex={-1} onFocus={onFocus} aria-label={`${platform} comment by ${author}`}>
        <button type="button" className="tm-review-thread__fold" aria-expanded={false} onClick={() => { setOpened(true); keepKeys(); }}>
          <span className="tm-review-thread__author">{author}</span>
          <span className="tm-review-thread__summary">{discussionSummary(discussion)}</span>
        </button>
        {state ?? verdict ? <span>{state ?? verdict}</span> : null}
        {openLink}
      </article>
    );
  }

  const [first, ...replies] = discussion.comments;
  const hiddenReplies = repliesOpen || replies.length <= REPLIES_SHOWN ? 0 : replies.length - 1;
  const shownReplies = hiddenReplies ? replies.slice(-1) : replies;
  // The platform keeps more replies than were read: the first and the latest are here.
  const elsewhere = discussion.commentCount - discussion.comments.length;
  const replaced = suggestionTarget(discussion, codeLines);
  return (
    <article
      ref={rootRef}
      className={`tm-review-thread tm-review-thread--discussion${focused ? ' tm-review-thread--focused' : ''}`}
      data-discussion-id={discussion.id}
      tabIndex={-1}
      onFocus={onFocus}
      aria-label={`${platform} comment by ${author}`}
    >
      <div className="tm-review-thread__comment">
        <Avatar name={first?.author} className="tm-review-thread__avatar" />
        <header className="tm-review-thread__head">
          <span className="tm-review-thread__author">{author}</span>
          {verdict ? <span className="tm-review-thread__round">{verdict}</span> : null}
          <CommentAge comment={first} />
          {about ? <span className="tm-review-thread__about">{about}</span> : null}
          {answered ? <AnswerState answer={answered} /> : state ? <span className="tm-review-thread__round">{state}</span> : null}
          <span className="tm-review-thread__spacer" />
          <span className="tm-review-thread__actions">
            {/* An answered thread goes in the request again from under the answer, in the person's words. */}
            {onToggleInclude && !discussion.resolved && (!answered?.onRequestAgain || inRequest) ? (
              <Tooltip label={inRequest ? 'Take out of the request' : 'Add to the request'} shortcut="F">
                <button type="button" className="ghost-button tm-review-thread__include" aria-pressed={inRequest} onClick={() => {
                  onToggleInclude(discussion.id);
                  // Out of the request, a thread that starts as one line folds again.
                  if (inRequest && foldedByDefault && !opened) keepKeys();
                }}>
                  {inRequest ? <><Check size={13} aria-hidden="true" />In request</> : 'Add to request'}
                </button>
              </Tooltip>
            ) : null}
            {onAsk ? (
              <Tooltip label="Ask about this discussion">
                <button type="button" className="tm-iconbtn tm-review__mini" aria-label="Ask about this discussion" onClick={onAsk}>
                  <AgentMark />
                </button>
              </Tooltip>
            ) : null}
            {/* Settling the thread is on its head, as a check: pressed, it is resolved. */}
            {onResolve && discussion.resolvable ? (
              <Tooltip label={discussion.resolved ? 'Reopen thread' : 'Resolve thread'}>
                <button
                  type="button"
                  className="tm-iconbtn tm-review__mini tm-review-thread__resolve-toggle"
                  aria-label="Resolve thread"
                  aria-pressed={discussion.resolved}
                  disabled={!resolution.running && Boolean(held)}
                  aria-busy={resolution.state().busy || undefined}
                  aria-describedby={held?.id}
                  onClick={() => resolve(!discussion.resolved)}
                >
                  <CircleCheck size={13} aria-hidden="true" />
                </button>
              </Tooltip>
            ) : null}
            {openLink}
            {foldedByDefault && !inRequest ? (
              <Tooltip label="Fold">
                <button type="button" className="tm-iconbtn tm-review__mini tm-review-thread__fold-toggle" aria-expanded={true} aria-label="Fold"
                  onClick={() => { setOpened(false); keepKeys(); }}>
                  <DisclosureChevron />
                </button>
              </Tooltip>
            ) : null}
          </span>
        </header>
        {location ? <span className="tm-review-thread__location">{location}</span> : null}
        {first ? <CommentBody comment={first} platform={platform} replaced={replaced} /> : null}
      </div>
      {replies.length ? (
        <div className="tm-review-thread__replies">
          {/* The replies between the first comment and the latest ones stay on the platform. */}
          {elsewhere > 0 ? <p className="tm-review-thread__earlier">{elsewhere} more {elsewhere === 1 ? 'reply' : 'replies'} on {platform}</p> : null}
          {hiddenReplies ? (
            <button type="button" className="tm-review-thread__more" aria-expanded={false} onClick={() => { setRepliesOpen(true); keepKeys(); }}>
              <DisclosureChevron />{hiddenReplies} more {hiddenReplies === 1 ? 'reply' : 'replies'}
            </button>
          ) : null}
          {shownReplies.map((comment, index) => (
            <div key={`${comment.createdAt ?? ''}:${index}`} className="tm-review-thread__comment tm-review-thread__reply">
              <Avatar name={comment.author} className="tm-review-thread__avatar" />
              <span className="tm-review-thread__reply-head">
                <span className="tm-review-thread__author">{comment.author ?? 'Unknown'}</span>
                <CommentAge comment={comment} />
              </span>
              <CommentBody comment={comment} platform={platform} replaced={replaced} />
            </div>
          ))}
        </div>
      ) : null}
      {answered ? <RequestItemAnswer answer={answered} /> : null}
      <ActionError error={resolution.error} className="tm-review-thread__error" />
      {warning ? <p className="form-error tm-review-thread__error" role="alert">{warning}</p> : null}
      {/* Answering is the conversation's last row, as on the platform. */}
      {reply && !discussion.resolved ? (
        <ReplyComposer reply={reply} author={author} platform={platform} resolvable={discussion.resolvable && !discussion.resolved}
          onWarning={setWarning} held={held} />
      ) : null}
    </article>
  );
}

/**
 * The reply row under a discussion: the person's mark and a field that grows
 * into the composer when they write. Once the agent answered, the reply starts
 * from the fact Task Monki observed, "Changed in <head>.", or from nothing; the
 * agent's own words stay quoted above, for the person alone. Resolving is the
 * person's choice beside Reply, unchecked until they check it. Nothing posts
 * until they post it.
 */
function ReplyComposer({ reply, author, platform, resolvable, onWarning, held }: {
  reply: DiscussionReply;
  author: string;
  platform: string;
  resolvable: boolean;
  /** The reply landed but something after it did not, such as resolving. */
  onWarning(message: string): void;
  /** Why posting waits: the words can be written, and go once it does not. */
  held?: ReviewHold;
}) {
  const inputId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [text, setText] = useState(reply.text ?? '');
  const [resolve, setResolve] = useState(false);
  const [focused, setFocused] = useState(false);
  // The drafted fact starts the reply once, the first time the person opens it.
  const [started, setStarted] = useState(Boolean(reply.text));
  // The draft the field was seeded with, while the person has not changed it. A reply that follows its
  // draft takes a later one: the change it says may be read after the field opened.
  const [seededWith, setSeededWith] = useState<string>();
  const draftBody = reply.draft?.body ?? '';
  if (seededWith !== undefined && seededWith !== draftBody && text === seededWith) {
    setSeededWith(draftBody);
    setText(draftBody);
  }
  const posting = useAction();
  const busy = Boolean(posting.running);
  const open = focused || busy || Boolean(text);
  const write = (value: string) => {
    setText(value);
    reply.onTextChange(value || undefined);
  };
  // Leaving the row hands the keys back to the thread, where R returns to it.
  const leave = () => formRef.current?.closest<HTMLElement>('[data-discussion-id]')?.focus({ preventScroll: true });
  const cancel = () => {
    write('');
    setResolve(false);
    posting.clear();
    leave();
  };
  const post = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || held || !text.trim()) return;
    const posted = await posting.run(async () => {
      const warning = await reply.onPost(text.trim(), resolvable && resolve);
      write('');
      setResolve(false);
      // Posted, the row folds back to its field, wherever the keys were.
      setFocused(false);
      leave();
      if (warning) onWarning(warning);
    });
    // The words stay for another try, with the caret in them.
    if (!posted) formRef.current?.querySelector('textarea')?.focus();
  };
  return (
    <form
      ref={formRef}
      className={`tm-review-thread__reply-row${open ? ' tm-review-thread__reply-row--open' : ''}`}
      onSubmit={(event) => void post(event)}
      onFocus={() => {
        setFocused(true);
        if (started) return;
        setStarted(true);
        // The drafted fact is only in the field: what is kept for the task is what the person typed.
        if (!text) {
          setSeededWith(draftBody);
          setText(draftBody);
        }
      }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}
    >
      <Avatar name={reply.viewer} className="tm-review-thread__avatar" />
      <label className="tm-visually-hidden" htmlFor={inputId}>Reply to {author}</label>
      <textarea
        id={inputId}
        className="tm-review-thread__reply-input"
        rows={1}
        value={text}
        readOnly={busy}
        placeholder="Reply"
        onChange={(event) => write(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); if (text) leave(); else cancel(); }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void post(); }
        }}
      />
      {open ? (
        <div className="tm-review-thread__reply-tools">
          {resolvable ? (
            <label className="tm-resolve-check">
              {/* The row is a form, where Enter on the check would post the reply; only ⌘↵ posts, as in the field. */}
              <input type="checkbox" checked={resolve} disabled={busy} onChange={(event) => setResolve(event.target.checked)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  if (event.metaKey || event.ctrlKey) void post();
                }} />
              <span>Resolve thread</span>
            </label>
          ) : null}
          <span className="tm-review-comment-composer__spacer" />
          <button type="button" className="ghost-button button--sm" disabled={busy} onClick={cancel}>Cancel</button>
          <Tooltip label={`Reply on ${platform}`} shortcut={SUBMIT_SHORTCUT}>
            <ActionButton action={posting} type="submit" className="primary-button button--sm" label="Reply" busyLabel="Posting…"
              disabled={Boolean(held) || !text.trim()} aria-describedby={held?.id} />
          </Tooltip>
        </div>
      ) : null}
      <ActionError error={posting.error} />
    </form>
  );
}

/** The lines a thread's suggestion replaces, by how far it reaches above and below the thread's own. */
function suggestionTarget(
  discussion: Pick<DiscussionView, 'line' | 'endLine' | 'outdated'>,
  codeLines: ((start: number, end: number) => string[] | undefined) | undefined
): ((above: number, below: number) => string[] | undefined) | undefined {
  if (!codeLines || !discussion.line || discussion.outdated) return undefined;
  const start = discussion.line;
  const end = discussion.endLine && discussion.endLine > start ? discussion.endLine : start;
  return (above, below) => codeLines(start - above, end + below);
}

/** A platform comment's words under its author; one the platform cut short says where the rest is. */
function CommentBody({ comment, platform, replaced }: {
  comment: RemoteWorkComment;
  platform: string;
  /** The lines a suggestion in it replaces, when the diff shows them. */
  replaced?(above: number, below: number): string[] | undefined;
}) {
  return (
    <CommentText text={discussionCommentText(comment.body)} replaced={replaced}>
      {comment.truncated ? <p className="tm-review-thread__earlier">Continues on {platform}</p> : null}
    </CommentText>
  );
}

/**
 * The words of any comment in a band, the person's own and other people's
 * alike: rendered markdown with its suggested changes, clamped when long until
 * asked for in full, as the Overview's request is.
 */
export function CommentText({ text, replaced, children }: {
  text: string;
  /** The lines a suggestion in it replaces, when the diff shows them. */
  replaced?(above: number, below: number): string[] | undefined;
  /** What follows the words, such as where the rest of a cut comment is. */
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const textId = useId();
  const overflowing = useClampOverflow(textRef, expanded, text);
  return (
    <div className="tm-review-thread__body">
      <div ref={textRef} id={textId} className={`tm-review-thread__text${expanded ? '' : ' tm-review-thread__text--clamped'}`}>
        {commentParts(text).map((part, index) => part.kind === 'text'
          ? <MessageMarkdown key={index} text={part.text} />
          : <SuggestedChange key={index} lines={part.lines} replaced={replaced?.(part.above, part.below)} />)}
      </div>
      {overflowing || expanded ? (
        <button type="button" className="tm-review-thread__more" aria-expanded={expanded} aria-controls={textId} onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show less' : 'Show full comment'}
        </button>
      ) : null}
      {children}
    </div>
  );
}

/**
 * A suggested change as a diff: the lines it replaces, when the diff shows
 * them, then the lines it suggests. An empty suggestion removes the lines.
 */
function SuggestedChange({ lines, replaced }: { lines: readonly string[]; replaced?: readonly string[] }) {
  return (
    <figure className="tm-suggestion">
      <figcaption className="tm-suggestion__label">Suggested change</figcaption>
      <div className="tm-suggestion__lines">
        {replaced?.map((line, index) => (
          <div key={`removed:${index}`} className="tm-suggestion__line tm-suggestion__line--removed">
            <span aria-hidden="true">−</span>
            <code><span className="tm-visually-hidden">Removed: </span>{line || ' '}</code>
          </div>
        ))}
        {lines.map((line, index) => (
          <div key={`added:${index}`} className="tm-suggestion__line tm-suggestion__line--added">
            <span aria-hidden="true">+</span>
            <code><span className="tm-visually-hidden">Added: </span>{line || ' '}</code>
          </div>
        ))}
      </div>
    </figure>
  );
}

function CommentAge({ comment }: { comment: RemoteWorkComment | undefined }) {
  const age = comment?.createdAt ? formatShortAge(comment.createdAt) : undefined;
  if (!age || !comment?.createdAt) return null;
  return <time className="tm-review-thread__time" dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString()}>{age}</time>;
}
