import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type {
  PullRequestMergeMethod,
  PullRequestMergeOptions,
  PullRequestReply,
  ReplyToPullRequestResult
} from '../../shared/contracts';
import { mergeHoldLine, movedBase } from '../model/prStatus';
import type { ReplyDraft } from '../model/pullRequestFeedback';
import { REVIEW_OUTCOME_LABELS } from '../model/reviewRounds';
import { TextField } from '../parts/TextField';
import { Link } from '../parts/Link';
import { Checkbox } from '../parts/Checkbox';
import { Button } from '../parts/Button';
import { Dialog } from '../parts/Dialog';
import { Line } from '../parts/Line';
import { Bone, SameSize, Skeleton } from '../parts/Skeleton';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { AnswerQuote } from './ReviewRound';
import { State, StatusGlyph } from '../parts/State';
import { useAction } from '../parts/useAction';
import { failureMessage } from '../model/failureMessage';
import { FieldError } from '../parts/Field';
import { Notice } from '../parts/Notice';
import { Segmented } from '../parts/Segmented';

/** What the app does first where only the base holds a merge. */
const BRINGS_BASE = {
  CONFLICTS: 'Its agent brings both sides together first. Then it comes back to you.',
  BEHIND: 'The app brings it in first, and merges once the checks passed.'
} as const;
/** A method's segment and the verb its merge button says, in the platform's words. */
const METHOD_WORDS: Record<'GitHub' | 'GitLab', Record<PullRequestMergeMethod, { segment: string; action: string }>> = {
  GitHub: {
    MERGE: { segment: 'Merge commit', action: 'Merge' },
    SQUASH: { segment: 'Squash', action: 'Squash and merge' },
    REBASE: { segment: 'Rebase', action: 'Rebase and merge' }
  },
  GitLab: {
    MERGE: { segment: 'Merge', action: 'Merge' },
    SQUASH: { segment: 'Squash', action: 'Squash and merge' },
    REBASE: { segment: 'Rebase', action: 'Rebase and merge' }
  }
};

/**
 * Merging is the person's step, confirmed here with the method the
 * repository allows. The merge is of the head shown: the platform refuses it
 * when the pull request moved since.
 */
export function MergePullRequestModal({
  platform,
  noun,
  headSha,
  several,
  url,
  ownBranch,
  loadOptions,
  onSubmit,
  onBringBase,
  onCancel,
  fallbackReturnFocusRef
}: {
  platform: 'GitHub' | 'GitLab';
  /** "pull request" or "merge request". */
  noun: string;
  headSha: string;
  /** More than one, in the order in which they merge, in place of the one head. */
  several?: { count: number; list: ReactNode };
  /** The pull request's page, where the person goes when GitHub holds the merge. */
  url?: string;
  /** Task Monki's own task branch: deleting it with the merge is the default. Someone else's branch is theirs to keep. */
  ownBranch: boolean;
  loadOptions(): Promise<PullRequestMergeOptions>;
  onSubmit(method: PullRequestMergeMethod, deleteBranch: boolean): Promise<void>;
  /** Where only the base went on, the app brings it in first. Absent where nobody does that for the person. */
  onBringBase?(method: PullRequestMergeMethod): Promise<void>;
  onCancel(): void;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [options, setOptions] = useState<PullRequestMergeOptions>();
  const [method, setMethod] = useState<PullRequestMergeMethod>();
  const [deleteBranch, setDeleteBranch] = useState(ownBranch);
  const merge = useAction();
  const busy = Boolean(merge.running);
  const [loadError, setLoadError] = useState<string>();
  // Read once when the dialog opens; the merge itself is checked again by the platform.
  const load = useRef(loadOptions);
  useEffect(() => {
    let canceled = false;
    load.current().then(
      (loaded) => {
        if (canceled) return;
        setOptions(loaded);
        setMethod(loaded.defaultMethod);
      },
      (caught: unknown) => { if (!canceled) setLoadError(failureMessage(caught, `Could not read how this ${noun} can merge.`)); }
    );
    return () => { canceled = true; };
  }, [noun]);
  // Until the platform answers, the dialog reads it: its branches wait as bones, and Merge waits (DESIGN.md 6.6).
  const reading = !options && !loadError;
  const words = METHOD_WORDS[platform];
  // GitHub's word on this person merging this head now: when it holds the merge, the reason replaces the choices.
  const held = options?.gate ? mergeHoldLine(options.gate, { headSha, ...(options.base ? { base: options.base } : {}) }) : undefined;
  const moved = onBringBase && options?.gate ? movedBase(options.gate, { headSha }) : undefined;
  const offersDelete = Boolean(!several && !held && options?.canDeleteBranch && !options.deletesBranchOnMerge);
  const submit = () => {
    if (method && moved) void merge.run(() => onBringBase!(method));
    else if (method && !held) void merge.run(() => onSubmit(method, offersDelete && deleteBranch));
  };
  return (
    <Dialog title={several ? `Merge ${several.count} ${noun}s` : `Merge ${noun}`} step={merge} onClose={onCancel} onSubmit={submit} aria-busy={reading || undefined} fallbackReturnFocusRef={fallbackReturnFocusRef}
      action={<Button look="main" state={merge.state()} busy="Merging…" others={Object.values(words).map(({ action }) => action)} submits disabled={!method || Boolean(held && !moved)}>{moved === 'CONFLICTS' ? 'Bring together' : method ? words[method].action : 'Merge'}</Button>}>
      {several ? several.list : <Line>
        {reading ? <Skeleton><Bone size="short" /></Skeleton> : null}
        {options?.head ? <Text role="code" tone="soft" lines={1} title={options.head}>{options.head}</Text> : null}
        {options?.base ? <Text role="code" tone="soft">{options.head ? `→ ${options.base}` : options.base}</Text> : null}
        <Text role="code" tone="quiet" title={headSha}>{headSha.slice(0, 7)}</Text>
      </Line>}
      {/* Every choice the platform may allow holds the dialog's size, whatever it then allows. */}
      {several && !reading && !held && (options?.methods.length ?? 0) < 2 ? null : <SameSize holds={<Stack>
        <Segmented label="Merge method" value="MERGE" onChange={() => undefined} options={[{ value: 'MERGE', label: words.MERGE.segment }]} />
        {ownBranch ? <Checkbox label="Delete branch" checked={false} onChange={() => undefined} /> : null}
      </Stack>}>
        <Stack>
          {held ? <Text block tone="soft" live>{held}{moved ? `. ${BRINGS_BASE[moved]}` : url ? <> <Link href={url}>Open on {platform}</Link></> : null}</Text> : null}
          {options && !held && options.methods.length > 1 ? (
            <Segmented label="Merge method" value={method} onChange={setMethod} disabled={busy} options={options.methods.map((value) => ({ value, label: words[value].segment }))} />
          ) : null}
          {offersDelete && options?.head ? (
            <Checkbox label={<>Delete <Text role="code">{options.head}</Text></>} checked={deleteBranch} disabled={busy} onChange={setDeleteBranch} />
          ) : null}
        </Stack>
      </SameSize>}
      <Notice>{loadError}</Notice>
    </Dialog>
  );
}

interface ReplyState {
  include: boolean;
  body: string;
  resolve: boolean;
}

/**
 * The discussions the agent answered, each with a reply the person writes and
 * posts where the discussion lives. A reply starts from the fact Task Monki
 * observed, or from nothing; the agent's own words are quoted above it for the
 * person alone and never posted. Nothing is posted until the person posts it,
 * every reply is theirs to edit or leave out, and resolving a thread is their
 * call, unchecked until they check it: the agent's "Fixed" is its own report,
 * not a verdict.
 */
export function ReplyToReviewersModal({
  platform,
  agent,
  drafts,
  reviewers,
  onSubmit,
  onCancel,
  fallbackReturnFocusRef
}: {
  platform: 'GitHub' | 'GitLab';
  /** Who answered: its name heads each quoted answer. */
  agent: string;
  drafts: ReplyDraft[];
  /** Reviewers who asked for changes, who can be asked to review again from here. */
  reviewers: string[];
  onSubmit(replies: PullRequestReply[], reviewers: string[]): Promise<ReplyToPullRequestResult>;
  onCancel(): void;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [replies, setReplies] = useState<Record<string, ReplyState>>(() => Object.fromEntries(
    drafts.map((draft) => [draft.discussionId, { include: true, body: draft.body, resolve: false }])
  ));
  const [asked, setAsked] = useState<Set<string>>(() => new Set(reviewers));
  const post = useAction();
  const busy = Boolean(post.running);
  const [failed, setFailed] = useState<ReplyToPullRequestResult['failed']>([]);
  const [posted, setPosted] = useState<Set<string>>(() => new Set());
  // The drafts as the dialog opened: a reply that lands leaves the live drafts, and what became of it stays in view here.
  const [shown] = useState(drafts);
  // A reply the person has not changed follows its draft: the change it says may be read after the dialog opened.
  const [seeded, setSeeded] = useState(drafts);
  if (drafts !== seeded) {
    const before = new Map(seeded.map((draft) => [draft.discussionId, draft.body]));
    const followed = drafts.filter((draft) => before.has(draft.discussionId) && draft.body !== before.get(draft.discussionId)
      && replies[draft.discussionId]?.body === before.get(draft.discussionId));
    setSeeded(drafts);
    if (followed.length > 0) {
      setReplies((current) => ({ ...current, ...Object.fromEntries(followed.map((draft) => [draft.discussionId, { ...current[draft.discussionId]!, body: draft.body }])) }));
    }
  }
  const remaining = shown.filter((draft) => !posted.has(draft.discussionId));
  const chosen = remaining.filter((draft) => replies[draft.discussionId]?.include);
  const empty = chosen.some((draft) => !replies[draft.discussionId]?.body.trim());
  const count = chosen.length;
  // Every reply landed and no one is left to ask: nothing is left to post, so only Close stays.
  const done = remaining.length === 0 && asked.size === 0;
  // Why posting waits, said once: a chosen reply with no words, or nothing chosen.
  const reason = done ? undefined : empty ? 'Write each reply first' : count === 0 && asked.size === 0 ? 'Choose a reply first' : undefined;
  const update = (id: string, change: Partial<ReplyState>) => setReplies((current) => ({ ...current, [id]: { ...current[id]!, ...change } }));
  const submit = () => {
    if (done || reason) return;
    void post.run(async () => {
      const result = await onSubmit(
        chosen.map((draft) => ({ discussionId: draft.discussionId, body: replies[draft.discussionId]!.body.trim(), resolve: replies[draft.discussionId]!.resolve })),
        [...asked]
      );
      if (result.failed.length === 0) {
        onCancel();
        return;
      }
      // What landed leaves the list; what the platform refused stays with its reason. A reply
      // whose thread stayed open landed too, and stays only to say so.
      const refused = new Set(result.failed.filter((failure) => !failure.replied).map((failure) => failure.discussionId).filter(Boolean));
      setPosted((current) => new Set([...current, ...chosen.map((draft) => draft.discussionId).filter((id) => !refused.has(id))]));
      if (result.requested.length > 0) setAsked(new Set());
      setFailed(result.failed);
    });
  };
  const label = count === 0 ? (asked.size > 0 ? 'Ask for review' : 'Post replies')
    : `Post ${count} ${count === 1 ? 'reply' : 'replies'}`;

  return (
    <Dialog title={`Reply on ${platform}`} top step={post} onClose={onCancel} onSubmit={submit} close={posted.size > 0 ? 'Close' : 'Cancel'} fallbackReturnFocusRef={fallbackReturnFocusRef}
      action={done ? null : <Button look="main" state={post.state()} busy="Posting…" submits held={reason}>{label}</Button>}>
      <Stack gap="sections" list>
        {shown.map((draft) => {
          const state = replies[draft.discussionId]!;
          const failure = failed.find((candidate) => candidate.discussionId === draft.discussionId);
          const about = <><Text role="name">{draft.author ? `@${draft.author}` : 'Comment'}</Text>{draft.location ? <> <Text role="code" tone="quiet">{draft.location}</Text></> : null}</>;
          if (posted.has(draft.discussionId)) {
            return failure?.replied ? (
              <Stack key={draft.discussionId} gap="items">
                <Line end={<State tone="quiet">Replied</State>}><StatusGlyph kind="verified" /><Text>{about}</Text></Line>
                <FieldError>{failure.error}</FieldError>
              </Stack>
            ) : null;
          }
          return (
            <Stack key={draft.discussionId} gap="items">
              <Line end={<State tone={draft.outcome === 'FIXED' ? 'done' : 'quiet'}>{REVIEW_OUTCOME_LABELS[draft.outcome]}</State>}>
                <Checkbox label={about} note={draft.summary} checked={state.include} disabled={busy} onChange={(include) => update(draft.discussionId, { include })} />
              </Line>
              {state.include ? <>
                {draft.note ? <AnswerQuote agent={agent} at={draft.answeredAt} note={draft.note} /> : null}
                <TextField label={`Reply to ${draft.author ? `@${draft.author}` : 'the comment'}`} lines={2} value={state.body} disabled={busy}
                  onChange={(body) => update(draft.discussionId, { body })} />
                {draft.resolvable ? (
                  <Checkbox label="Resolve thread" checked={state.resolve} disabled={busy} onChange={(resolve) => update(draft.discussionId, { resolve })} />
                ) : null}
              </> : null}
              <FieldError>{failure?.error}</FieldError>
            </Stack>
          );
        }).filter(Boolean)}
      </Stack>
      {reviewers.length > 0 ? (
        <Stack gap="items">
          {reviewers.map((name) => (
            <Checkbox key={name} label={`Ask @${name} to review again`} checked={asked.has(name)} disabled={busy} onChange={(ask) => setAsked((current) => {
              const next = new Set(current);
              if (ask) next.add(name);
              else next.delete(name);
              return next;
            })} />
          ))}
        </Stack>
      ) : null}
      {failed.filter((failure) => failure.reviewer).map((failure) => (
        <Notice key={failure.reviewer}>{failure.error}</Notice>
      ))}
    </Dialog>
  );
}
