import { useRef, useState, type ReactNode } from 'react';
import { Checkbox } from '../parts/Checkbox';
import { TextField } from '../parts/TextField';
import { Link } from '../parts/Link';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { remoteProviderName, type RemoteWorkComment } from '../../shared/contracts';
import { commentParts, discussionAuthor, discussionCommentText, discussionSummary, reviewVerdictWords, type DiscussionView, type ReplyDraft } from '../model/pullRequestFeedback';
import { discussionStateWord } from '../model/reviewRounds';
import { formatShortAge } from '../model/timeAgo';
import { DiffBand, DiffSaid, DiffSuggestion } from '../parts/Diff';
import { Line } from '../parts/Line';
import { LongText } from '../parts/LongText';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { Prose } from '../parts/Prose';
import { AnswerState, RequestItemAnswer, type ItemAnswer } from './ReviewRound';
import { SUBMIT_SHORTCUT } from '../parts/Tooltip';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import type { ReviewHold } from '../model/reviewRounds';
import { Notice } from '../parts/Notice';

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
    <IconButton icon="outside" label={`Open on ${platform}`} href={discussion.url} />
  ) : null;

  const and = { 'data-discussion-id': discussion.id };
  const name = `${platform} comment by ${author}`;
  if (foldedByDefault && !opened && !inRequest) {
    return (
      <DiffBand ref={rootRef} and={and} label={name} folded onFocus={onFocus} onPress={() => { setOpened(true); keepKeys(); }}
        end={<>{state ?? verdict ? <Text role="note">{state ?? verdict}</Text> : null}{openLink}</>}>
        <Text role="note" strong>{author}</Text><Text role="note" lines={1}>{discussionSummary(discussion)}</Text>
      </DiffBand>
    );
  }

  const [first, ...replies] = discussion.comments;
  const hiddenReplies = repliesOpen || replies.length <= REPLIES_SHOWN ? 0 : replies.length - 1;
  const shownReplies = hiddenReplies ? replies.slice(-1) : replies;
  // The platform keeps more replies than were read: the first and the latest are here.
  const elsewhere = discussion.commentCount - discussion.comments.length;
  const replaced = suggestionTarget(discussion, codeLines);
  return (
    <DiffBand ref={rootRef} and={and} label={name} current={focused} onFocus={onFocus}>
      <DiffSaid who={{ name: first?.author }} head={<>
        <Text role="name" lines={1}>{author}</Text>
        {verdict ? <Text role="note">{verdict}</Text> : null}
        <CommentAge comment={first} />
        {about ? <Text role="note">{about}</Text> : null}
        {answered ? <AnswerState answer={answered} /> : state ? <Text role="note">{state}</Text> : null}
      </>} steps={<>
        {/* An answered thread goes in the request again from under the answer, in the person's words. */}
        {onToggleInclude && !discussion.resolved && (!answered?.onRequestAgain || inRequest) ? (
          <Button {...(inRequest ? { icon: 'check' } : {})} shortcut="F" pressed={inRequest} onPress={() => {
            onToggleInclude(discussion.id);
            // Out of the request, a thread that starts as one line folds again.
            if (inRequest && foldedByDefault && !opened) keepKeys();
          }}>{inRequest ? 'In request' : 'Add to request'}</Button>
        ) : null}
        {onAsk ? <IconButton icon="side-chat" label="Ask about this discussion" onPress={onAsk} /> : null}
        {/* Settling the thread is on its head, as a check: pressed, it is resolved. */}
        {onResolve && discussion.resolvable ? (
          <IconButton icon="done" label="Resolve thread" pressed={discussion.resolved} busy={resolution.state().busy} held={held?.reason} onPress={() => resolve(!discussion.resolved)} />
        ) : null}
        {openLink}
        {foldedByDefault && !inRequest ? <IconButton icon="chevron-up" label="Fold" onPress={() => { setOpened(false); keepKeys(); }} /> : null}
      </>}>
        {location ? <Text role="code" tone="quiet">{location}</Text> : null}
        {first ? <CommentBody comment={first} platform={platform} replaced={replaced} /> : null}
      </DiffSaid>
      {/* The replies between the first comment and the latest ones stay on the platform. */}
      {elsewhere > 0 ? <Text role="note" block>{elsewhere} more {elsewhere === 1 ? 'reply' : 'replies'} on {platform}</Text> : null}
      {hiddenReplies ? (
        <Text role="note"><Link opens={false} onPress={() => { setRepliesOpen(true); keepKeys(); }}>{hiddenReplies} more {hiddenReplies === 1 ? 'reply' : 'replies'}</Link></Text>
      ) : null}
      {shownReplies.map((comment, index) => (
        <DiffSaid key={`${comment.createdAt ?? ''}:${index}`} who={{ name: comment.author }} head={<><Text role="name" lines={1}>{comment.author ?? 'Unknown'}</Text><CommentAge comment={comment} /></>}>
          <CommentBody comment={comment} platform={platform} replaced={replaced} />
        </DiffSaid>
      ))}
      {answered ? <RequestItemAnswer answer={answered} /> : null}
      <ActionError error={resolution.error} />
      <Notice>{warning}</Notice>
      {/* Answering is the conversation's last row, as on the platform. */}
      {reply && !discussion.resolved ? (
        <ReplyComposer reply={reply} author={author} platform={platform} resolvable={discussion.resolvable && !discussion.resolved}
          onWarning={setWarning} held={held} />
      ) : null}
    </DiffBand>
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
  const post = async () => {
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
    <DiffSaid who={{ name: reply.viewer }}>
      <Stack ref={formRef} gap="items" label={`Reply to ${author}`} onSubmit={() => void post()}
        onKeyDown={(event) => {
          // Enter on the check would send the form; only ⌘↵ posts, as in the field.
          if (event.key !== 'Enter' || !(event.target as HTMLElement).matches('input')) return;
          event.preventDefault();
          if (event.metaKey || event.ctrlKey) void post();
        }}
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
        <TextField label={`Reply to ${author}`} lines={open ? 2 : 1} value={text} readOnly={busy} placeholder="Reply" onChange={write} onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); if (text) leave(); else cancel(); }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void post(); }
        }} />
        {open ? (
          <Line tools end={<>
            <Button disabled={busy} onPress={cancel}>Cancel</Button>
            <Button look="main" shortcut={SUBMIT_SHORTCUT} state={posting.state()} busy="Posting…" submits held={held?.reason} disabled={!text.trim()}>Reply</Button>
          </>}>
            {resolvable ? <Checkbox label="Resolve thread" checked={resolve} disabled={busy} onChange={setResolve} /> : null}
          </Line>
        ) : null}
        <ActionError error={posting.error} />
      </Stack>
    </DiffSaid>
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
      {comment.truncated ? <Text role="note" block>Continues on {platform}</Text> : null}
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
  return (
    <Stack gap="lines">
      <LongText lines={12}>
        {commentParts(text).map((part, index) => part.kind === 'text'
          ? <Prose key={index} text={part.text} />
          : <DiffSuggestion key={index} lines={part.lines} replaced={replaced?.(part.above, part.below)} />)}
      </LongText>
      {children}
    </Stack>
  );
}

function CommentAge({ comment }: { comment: RemoteWorkComment | undefined }) {
  const age = comment?.createdAt ? formatShortAge(comment.createdAt) : undefined;
  if (!age || !comment?.createdAt) return null;
  return <Text role="note" title={new Date(comment.createdAt).toLocaleString()}>{age}</Text>;
}
