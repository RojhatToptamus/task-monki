import {
  REMOTE_WORK_LIMITS,
  REMOTE_WORK_SNAPSHOT_SCHEMA,
  boundRemoteText,
  visibleRemoteText,
  type RemoteChange,
  type RemoteChangedFile,
  type RemoteRepositoryRef,
  type RemoteWorkComment,
  type RemoteWorkKind,
  type RemoteWorkRef,
  type RemoteWorkSnapshot,
  type RemoteWorkSummary
} from '../../shared/remoteWork';

const FILES_AT_ONCE = 100;

/** A pull or merge request as its platform reports it, read for opening. */
export interface RemotePullRequest {
  summary: RemoteWorkSummary;
  snapshot: RemoteWorkSnapshot;
  headRefName: string;
  headSha: string;
  /** Absent when the head repository was deleted. */
  headRepositoryPath?: string;
  crossRepository: boolean;
  baseRefName: string;
  /**
   * GitHub reports the target branch tip, and Task Monki computes the merge
   * base; GitLab reports the merge base itself.
   */
  baseSha: string;
  baseIsMergeBase: boolean;
}

/** Reads one platform's issues and pull requests. Platform text is untrusted. */
export interface RemoteWorkReader {
  list(repository: RemoteRepositoryRef, kind: RemoteWorkKind, text: string | undefined): Promise<RemoteWorkSummary[]>;
  readIssue(ref: RemoteWorkRef): Promise<{ summary: RemoteWorkSummary; snapshot: RemoteWorkSnapshot }>;
  readPullRequest(ref: RemoteWorkRef): Promise<RemotePullRequest>;
  /** What the pull request changes, by the platform's own diff. Nothing is fetched into a checkout. */
  readChange(ref: RemoteWorkRef): Promise<RemoteChange>;
  /** The ref the host keeps a pull request's head at, which a fetch brings into a checkout. */
  pullRequestHeadRef(number: number): string;
  /** The kind a typed reference names by its sign on this host, where its sign names one: GitLab's `#12` is an issue. */
  referenceKind(query: string): RemoteWorkKind | undefined;
}

/** Reads the pages of a list of changed files, up to the limit. */
export async function readChangedFiles(page: (page: number, size: number) => Promise<RemoteChangedFile[]>): Promise<RemoteChange> {
  const files: RemoteChangedFile[] = [];
  for (let number = 1; ; number += 1) {
    const read = await page(number, FILES_AT_ONCE);
    files.push(...read);
    if (read.length < FILES_AT_ONCE) return { files };
    if (files.length >= REMOTE_WORK_LIMITS.files) return { files, more: true };
  }
}

/** The bounded text a task keeps: the body and the most recent comments. */
export function buildRemoteWorkSnapshot(input: {
  ref: RemoteWorkRef;
  url: string;
  title: string;
  state: string;
  author?: string;
  labels: readonly string[];
  body?: string;
  comments: ReadonlyArray<{ author?: string; createdAt?: string; body?: string }>;
  commentCount: number;
  capturedAt: string;
}): RemoteWorkSnapshot {
  const body = boundRemoteText(visibleRemoteText(input.body).trim(), REMOTE_WORK_LIMITS.body);
  const comments: RemoteWorkComment[] = input.comments
    .map((comment) => ({ ...comment, body: visibleRemoteText(comment.body).trim() }))
    // A comment that holds only hidden text says nothing a reader sees.
    .filter((comment) => comment.body)
    .slice(-REMOTE_WORK_LIMITS.comments)
    .map((comment) => {
      const text = boundRemoteText(comment.body, REMOTE_WORK_LIMITS.comment);
      return {
        ...(comment.author ? { author: comment.author } : {}),
        ...(comment.createdAt ? { createdAt: comment.createdAt } : {}),
        body: text.text,
        truncated: text.truncated
      };
    });
  return {
    schema: REMOTE_WORK_SNAPSHOT_SCHEMA,
    number: input.ref.number,
    url: input.url,
    // Display text is trimmed here: the store keeps no surrounding whitespace.
    title: boundRemoteText(visibleRemoteText(input.title), REMOTE_WORK_LIMITS.title).text.trim() || 'Untitled',
    state: input.state,
    ...(input.author ? { author: input.author } : {}),
    labels: input.labels.slice(0, REMOTE_WORK_LIMITS.labels).map((label) => boundRemoteText(visibleRemoteText(label), 100).text.trim()).filter(Boolean),
    body: body.text,
    bodyTruncated: body.truncated,
    comments,
    commentCount: Math.max(input.commentCount, comments.length),
    capturedAt: input.capturedAt
  };
}
