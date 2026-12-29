# PR Status Card Flow

Date: 2026-12-29

This document describes the current Task Monki PR Status implementation and
delivery workflow. While a pull request is open, its step is the Overview's Now
panel (`deliveryStep` in `src/renderer/ui/TaskDetail.tsx`), and the pull request
itself is the first group of the record column (`PullRequestRecord`, driven by
`buildPullRequestRecord` in `src/renderer/model/pullRequestRecord.ts`). Before a
pull request exists, `PrStatusCard` (`src/renderer/ui/PrStatusCard.tsx`) offers
to open one. Both read `buildPrStatusViewModel` and `buildPrStatusActionState`
in `src/renderer/model/prStatus.ts`. One set of handlers
(`deliveryActions` in `src/renderer/ui/useTaskActions.tsx`) calls the task's
host's operations. Every description that Task Monki proposes ends with "Created with
Task Monki".

## Product Contract

PR Status is the single GitHub delivery surface in the task detail Overview.
It answers:

- does this task have a linked PR?
- is the local worktree ahead of the PR, behind it, dirty, stale, or diverged?
- are GitHub checks passing, pending, canceled, blocked, or failing?
- is GitHub review waiting or requesting changes, from whom, and how many
  review threads are unresolved?
- is GitHub reporting the PR mergeable, merged, or closed without merge?
- which GitHub delivery action is currently valid?

While a linked pull request is not merged — open, or closed without merge,
where `Create draft PR` can start a new one — PR Status holds the Overview's
Now panel with one step: a title, the one fact the step turns on (`fact`: who
asked for changes, what is not pushed, or the base it is behind), and the
actions that take it, lead first. The panel's title is the board card's word
for the task, or the PR's headline when that word only repeats the lane; the
board's word follows the order below, so the title, the fact and the lead
action name the same blocker. Failed checks are listed in place of a fact, each
row opening the end of its log. A merged pull request hands the panel to finishing, and so
does an agent review that asks for action, since the board card leads with it.
While another step holds the panel, the pull request's actions stay on the
page as a Delivery section (`deliverySection`): its headline and fact as facts,
the same actions, quiet. It is left out while every action is paused, as while
the agent works, since it would only repeat the record.

The pull request's record sits first in the record column whenever one exists:
its state icon, number and title (a link to the platform), the branch and the
base it merges into, then a row per gate — Checks (a summary that opens into a
row per check, failures first; "Not reported yet" while a head's checks have
not registered), Reviews (each reviewer's own state), Threads
(unresolved, opening the Review tab), and Merge (no conflicts, behind or
conflicting with the base, held by branch rules or, on GitLab, by the reason no
other gate states, or merged and when). Merged or closed, it keeps only what
ended it. The refresh control and the time of the last reading sit in its head;
while a delivery action runs, Refresh is disabled and its reason takes the
time's place, tied to the control. It asks for nothing; the Now panel does. Before
any pull request exists, `Create draft PR` sits with the finishing actions when
finishing holds the Now panel, together with any publish failure line, and in
the PR Status section otherwise, under the same publish guard, so it appears
exactly once.

The step's actions, in the order they lead:

```text
Refresh              the recorded checks, reviews or merge state are for an earlier commit, or a push was refused after the PR was last read
Sync branch          a task opened from a PR, behind it or rewritten under it
Push update          the worktree holds commits or changes the PR does not, or a merge Git stopped on
Pull changes         the PR's branch moved beside the worktree's own commits, not on a fork or in an imported checkout
Update with <base>   the platform holds the merge on a base that moved, not on a fork or in an imported checkout
Fix checks           a check failed for the current head
Re-run failed        beside Fix checks, when a failed check is a job the platform ran in the PR's own repository (GitHub names its workflow)
Address comments     an unresolved thread or a review asking for changes was not sent
Reply on GitHub      the agent answered sent discussions and nobody replied since
Mark as ready        a current draft whose checks did not fail and whose base did not move
Merge                the evidence for the current head says the platform would merge it
Create draft PR      the PR closed without merge and the branch can be published
Archive task         the PR closed without merge
```

While the agent review holds the Now panel, Push update stands there, second and plain,
with the reason as the panel's fact, and not in the Delivery section. Each push that went
out says "Pushed." in a toast.

A base that moved leads over failed checks, as its step does: the headline
reads Merge blocked and the fact names the base ("Conflicts with main", "Behind
main"), while Fix checks stays offered after Update with <base>. A fork's pull
request, or one delivered from an imported checkout, reads the same but offers
no Update with <base> (`canUpdateBase`): Task Monki pushes nothing to a fork and
writes no commit in a checkout it does not own.

Pull changes and Update with <base> merge the commits the worktree lacks into
its branch (`mergePullRequestUpdate`). Task Monki fetches them as objects only,
with no ref moves, commits uncommitted work first as Push update does, after the person
saw it (`readPendingCommit`), records
`BRANCH_UPDATE_REQUESTED`, then runs `git merge --ff --no-edit` with hooks as
for a delivery commit (none for an opened pull request). A clean merge sends the
agent nothing: Push update is the next step. When Git stops on conflicts in text
it merged line by line, the merge stays in progress and the agent is asked to
resolve the listed files without Git commands that write. A file that needs a
version chosen instead (a deletion on one side, a binary, a link or a
submodule) undoes the merge, and the person merges in their editor or Git
client. While the merge is in progress, PR Status leads
with Push update (fact "Merge in progress": the agent cannot stage what it
fixed, so Git's count of conflicted files says nothing) and offers neither
update again. Push update refuses while a conflicted file still holds a conflict
marker (a line that starts `<<<<<<< ` or `>>>>>>> `) or still needs a version
chosen, then commits the merge and pushes. After a base merge, the merged base becomes the task's base, so the
diff holds only the task's own changes; after Pull changes merges a head that
brought base commits in, the task's base moves to the newest base commit the
branch holds. Neither update is offered on a fork or in an imported checkout.

In a task that a bot leads, the app reads the pull request by itself: every minute for the first ten minutes after a push
while its checks run, then every three minutes, and otherwise every fifteen. It keeps to the hold after readings that failed.
It borrows the same access as Refresh. `mergedBy` names the account that merged. `PR_MERGE_REQUESTED` holds the bot's id where a
bot merged by a right of its own, so its merge is told from a press of the person and from somebody else's.

Fix checks reads the end of each failing log first (`readPullRequestCheckLogs`,
at most three checks whose logs the platform serves, so a failed check of
another system takes none of them; 150 lines each, colour codes and timestamps
removed) and quotes it in the message as data. Only the last megabyte of a
log is read for that, and a log that marks its error ends at its last error;
credentials are redacted in the lines kept, before the last cut, which can fall
inside a long line. "Earlier lines left
out" says only that lines before the shown end were dropped. Re-run failed asks
the platform to run the failed checks again without sending the agent anything,
for a flaky check: on GitHub it posts
`repos/<owner>/<repo>/actions/runs/<run>/rerun-failed-jobs` for each failed
Actions run of the pull request's own repository, and on GitLab
`projects/:id/jobs/:job/retry` for each failed job of the merge request's own
project. Each run or job is asked on its own: one the platform refuses does not
stop the rest, and the step fails only when none started. A check from a fork's
run or another system is left to its platform. On GitHub the run and the job,
for a re-run and for a log alike, are those GitHub names for the head commit's
own check runs (`GITHUB_ACTIONS_JOBS_QUERY`, read once per step), matched to a
failed check by its address, never read from the address itself: a commit
status, whose address whoever posts it chooses, names no job. A pull request
with commits since its checks were read is refused: refresh, then try again.
`PR_CHECKS_RERUN_REQUESTED` records what was asked, and PR Status reads the
pull request again.

A head just pushed reports no checks until its CI registers them, and so does
a head for a moment after its failed checks are run again. When the pull
request had checks before, no checks for its head reads "Checks pending", with
"Not reported yet" on the record's Checks row, never Ready to merge, until a
reading taken a minute
after the head's checks went missing still finds none
(`checksMayNotHaveStarted`). PR Status reads the pull request when its task
opens and its last reading is old (Refresh Flow), on request, and after Task
Monki's own steps. It reads nothing on
window focus and does not poll, so that later reading is the person's Refresh;
the reading after Re-run failed waits a few seconds for the checks to be listed
again.

Mark as ready, Merge and the replies are the person's writes to the
platform, each an explicit click:

- Mark as ready is GraphQL's `markPullRequestReadyForReview`, or on GitLab removes the title's draft
  marker.
- Merge opens a dialog with the methods the repository allows (GitHub's
  `squashMergeAllowed` and its neighbours, GitLab's `squash_option`), the
  platform's default first, and Delete branch for a branch of the same
  repository that the platform does not delete itself (checked for the task's
  own branch, unchecked for a pull request someone else opened). It merges
  through `PUT .../pulls/N/merge` with `sha` set to the head the person saw, so
  the platform refuses a pull request that moved; no local branch moves,
  and the worktree is Task Monki's to manage. Task Monki observes the
  worktree first and refuses while it holds changes the pull request does not
  (uncommitted, unpushed, diverged or conflicted); a commit that already is the
  pull request's head is not unpushed work, whatever the local branch tracks.
  On GitLab the dialog follows
  the merge request's own Delete source branch choice, and the merge sends
  `should_remove_source_branch` only to delete, since an explicit false would
  override that choice. A merge that landed is not reported as failed when the
  reading after it fails; the next refresh records it.
- Reply on GitHub lists each discussion the agent answered Fixed or Not
  changed, with the agent's note quoted above the reply for the person alone,
  never posted, and a reply in the person's voice that they write, edit or
  leave out. It starts as "Changed in <head>." only when the agent answered
  Fixed and the thread's file changed since the review the request followed
  (`readReviewChanges`, from the code that review read to the worktree, which
  the pull request holds by then); otherwise it starts empty. Resolve thread,
  for a resolvable thread, starts unchecked: the agent's answer is its report,
  so resolving is the person's call. On GitHub it offers Ask <reviewer> to
  review again for each reviewer who requested changes. A thread takes its
  reply in place; a review or a comment, which has no thread, takes one comment
  that quotes what each reply answers. A refused reply does not stop the rest,
  and the dialog keeps each refusal with its reason; a reply that landed while
  resolving its thread failed stays in view, marked replied, and is not posted
  again. A reply that lands also clears what the person typed under that
  discussion in the Review tab; a refused one keeps it. With every reply posted and no one left to ask,
  only Close remains; while posting cannot start, the dialog says why ("Write
  each reply first", "Choose a reply first").
  `PR_REPLIES_POSTED` records which discussions were answered: a review's answer
  is a comment of its own, so this record is what keeps Reply from offering it
  again until a later request sends that discussion to the agent anew.
- In the Review tab, each open thread ends in a reply row, so a reply is
  written where the thread is read and can be checked against its code first.
  Once the agent answered the thread, its note is quoted above the reply row
  for the person alone, and the reply starts as in the dialog, from "Changed in
  <head>." or empty, with Resolve thread unchecked; the reply goes through the
  same path and the same record. The drafted fact only fills the field: Task
  Monki keeps just what the person typed, so a reply posted from the dialog
  does not come back in the row. The check on a thread's head resolves it, or
  reopens a resolved one, with no reply (GitHub's `resolveReviewThread` and
  `unresolveReviewThread`, GitLab's `resolved` on the discussion), and
  `PR_REPLIES_POSTED` records it as resolved or reopened. Each write reads the
  pull request again afterwards, and the worktree's evidence is recorded only
  when it changed, so the diff being read keeps its place.

Finish remains local acceptance. It owns `Commit`, `Mark done`, and
`Mark done anyway`, the owner override that is never the recommended step and
so never the filled primary. Before any pull request exists it also carries
`Create draft PR`, as described above; it never renders `Push update`.

History (the Overview's view of the Activity Timeline) renders beside PR Status
as supporting task context. It may
summarize meaningful delivery changes such as first PR availability, branch
publication failure, check verdict changes, GitHub review decisions, and merge
outcomes. Task Monki's own merge for Pull changes or Update with <base> is a Git
row, "Pull changes requested" or "Update with <base> requested", with "<ref> at
<short sha>": it is recorded before Git merges, so it names the step, and
conflicts Git stops on follow as their own row. It must not log
`Refresh GitHub` clicks or unchanged PR/check/review captures. PR Status
remains the place to inspect current delivery state and run GitHub delivery
actions.

## Source Of Truth

Task Monki owns workflow and evidence. GitHub and agent-runtime output are not
workflow truth until Task Monki records them.

Records used by the card:

- `Task.projection`
- `GitSnapshotRecord`
- `BranchPublicationRecord`
- `PullRequestSnapshotRecord`
- `CiRollupRecord`
- `ReviewRollupRecord`
- `MergeSnapshotRecord`

Shared status enums are in `src/shared/contracts.ts`:

- `GitStatus`
- `BranchPublicationStatus`
- `PullRequestStatus`
- `CiChecksStatus`
- `ReviewStatus`
- `MergeStatus`
- `CompletionPolicy`

The completion helpers are also shared:

- `completionPolicyRequiresMerge(policy)`
- `completionPolicyRequiresPassingChecks(policy)`

Renderer code must not infer delivery truth from raw provider messages or raw
GitHub responses. It reads the current Task Monki snapshot.

## Real Render Surface

Before a pull request exists, PR Status is an Overview section that offers
opening one:

```text
Pull request                         Updated Jul 2, 10:05  ↻
<headline, once there is one>
<lead: why opening one is or is not possible>
[Create draft PR]
<reason the action is disabled>
```

Once one exists, the pull request's record holds its facts (identity, state,
branches, checks, reviewers and threads), and a Delivery section holds the
steps above with the headline and the fact behind the first step. Delivery is
left out while every step is paused, as while the agent works.

Disabled buttons keep their normal button position. Actions in the Overview's
Now panel, the pull request's steps and Finish actions alike, and in the
Delivery section state each distinct reason once beside the actions, tied with
`aria-describedby`; past three actions, all but the first
two wait under More with their reasons inline. Create draft on the PR Status
card is the one PR Status action inside the `tm-actiontitle` wrapper: its HTML
`title` carries the reason unless it is the lead line, and the card states the
reason once below it. Refresh
is the exception: its reason stands in the refresh line, in place of the time,
unless the card already states it beside Create draft, and its tooltip only
names it.

Tones map to semantic CSS variables:

```text
neutral -> var(--neutral)
info    -> var(--info)
action  -> var(--action)
success -> var(--success)
error   -> var(--error)
```

Only `CHECKS_PENDING` pulses in the PR status headline.

## App APIs Used

The page calls these host operations through its host client, on the desktop
over This computer's port and in development at `POST /api/ops/<name>`. Each runs
the `TaskManagerService` method of the same name. The catalogue is
`src/shared/host/operations/` (`delivery.ts`, `remoteWork.ts`, `chats.ts`,
`tasks.ts`).

```text
createPullRequest            refreshGitHub               createDeliveryCommit
listRemoteWork               openPullRequest             syncPullRequest
markPullRequestReady         rerunPullRequestChecks      resolvePullRequestDiscussion
readPullRequestMergeOptions  mergePullRequest            replyToPullRequest
readPullRequestCheckLogs     mergePullRequestUpdate      transitionTask
sendChatMessage              (the request to the agent, for Fix checks or a merge conflict)
```

`TaskManagerService` serializes these task actions through `withTaskAction` so
two delivery mutations do not race for the same task.

## GitHub And Git Commands Used

Task Monki reaches GitHub only through its API, on every host: `GitHubService`
and `GitHubRemoteWork` make each call through `GitHubApi` from the host's own
process, with the token its place lent for that step of that call
(`withGitHostLoan`), for the loan's repository alone, and to GitHub's API alone.
No stored Git credential is used, and GitHub CLI never makes a call: Electron main
holds the person's link, which may ask `gh` for its sign-in, and lends a token per
operation (`DesktopGitHostLender`). Git takes the loan's
token from descriptor 3, and pushes and fetches go to the repository's https
address even where the checkout's remote is SSH, with or without a loan
(`gitHostGitAddress`). A Git command holding a loan runs no repository hook and
ignores the proxy, resolution, helper and transport a Git configuration names
(`AGENT_RUNTIME_ARCHITECTURE.md`). A failed job's log is fetched from the address GitHub
redirects to without the token, and only its end is kept. Marking a pull
request ready, replying on and resolving a thread are GraphQL mutations by node
id; the merge, the branch's deletion, review requests, comments and re-runs are
REST calls. On gitlab.com, `GitLabService` and `GitLabRemoteWork` do the
same through GitLab's REST API (`GitLabApi`), with the access token the
person pasted into Settings › Projects, which main lends per operation as
it lends GitHub's; Git sends it as `oauth2`, over https, and no GitLab CLI
runs. Self-managed GitLab is not supported. The card, records and rules below
are shared, and Task Monki's own words become MR, `!N` and GitLab, in PR Status and
in History alike. Push errors and check, branch and person names read as the
platform wrote them. A task is delivered on the host its repository's record
names: a Git host's repository on its own host; a folder added by
hand on its remote on GitHub or GitLab, `origin` first (`folderRemote`); a Local only folder nowhere, which preflight records as
`MISSING_REMOTE` with "This repository is Local only: none of its remotes is on
a Git host Task Monki delivers to." (`deliveryFor` in `TaskManagerService`, `deliveryProvider` in the
renderer, both from the record). Git's push and its recovery are the same on
every host (`src/core/remote/BranchPublisher.ts`); how a host words its refusal
of a push the person can make themselves is its adapter's `pushRefusal`. The checkout's GitHub
remote is `origin` when it is on GitHub, otherwise the first GitHub remote
(`upstream` first), read with the same remote grammar as GitLab's; preflight
records its canonical host and a URL without credentials.

GitHub's API surfaces used: `POST /repos/{owner}/{repo}/pulls` opens the draft;
one GraphQL read gives a pull request with its checks (`PULL_REQUEST_STATUS_QUERY`),
another the open pull requests of a branch (`OPEN_PULL_REQUESTS_QUERY`); review
feedback reads `PullRequest.reviewThreads`, `latestReviews`,
`latestOpinionatedReviews`, `reviewRequests` and `comments`
(https://docs.github.com/en/graphql/reference/objects#pullrequest).

### Conditions

Where a step cannot reach a repository for a reason the person can act on,
the host's adapter names a condition (`GitHostCondition`), said in fixed words
with the step that resolves it. On this computer a host names three:

| Condition | When | Words |
|---|---|---|
| `NOT_CONNECTED` | No link in this place | "Connect GitHub to deliver." |
| `EXPIRED` | The host no longer says whose the link's token is | "Your GitHub access expired. Connect GitHub again." |
| `SSO_REQUIRED` | GitHub's 403 with `X-GitHub-SSO` | "Authorize your GitHub access for <org> single sign-on." |

- `gitHostRefusalWords` is the one source of these words: New task and delivery
  say them alike. Any other refusal reads in the host's own words, which name
  what the token was not given; a repository the token does not reach reads
  "Your GitHub access does not reach <owner>/<repo>."
- A read whose loan main refused goes ahead without one (offline, a public
  repository), carrying the reason: a call in it that needs a token says that
  reason, "Could not reach GitHub. Try again." where main could not ask GitHub
  whose the sign-in is, or, with none named, "Connect GitLab to read
  <project>.", whatever it reads.
- A delivery's preflight records `NOT_CONNECTED` in `GitHubRepositoryRecord.status`
  when no loan holds the repository, on GitHub and GitLab alike; a refused loan
  stops the call before it records
  anything.
- A refused call carries its condition's words; a 401 keeps the code
  `SIGNED_OUT`, and main hears it when the loan ends, though the call handled it:
  the link expires once the host does not say whose the token is. Git's refusal of a
  loan's token counts only as Git's own `fatal: Authentication failed for
  '<the loan's address>'` in the loaned command (`GitHostTokenRefusedError`).
- Settings › Projects lists the repositories, then a Hosts group with one
  row per host, GitHub's and GitLab's (`GitHostRow`), read from main as the app
  opens, when a link changes and when the window gets the focus again, since
  `gh` signs in and out in a terminal; nothing polls.
- A fine-grained GitHub token has no permission for checks: GitHub answers a
  pull request with each check run null. Checks then read as one row named
  Checks with GitHub's own verdict on the head (`statusCheckRollup.state`), so
  they never read as none; it has no log and no re-run.
- Being unreachable or rate-limited is not a condition.

GitLab review feedback comes from `GET .../merge_requests/:iid/discussions`
(pages of 100, up to five), `.../reviewers` and `.../approvals`
(https://docs.gitlab.com/api/discussions/, https://docs.gitlab.com/api/merge_requests/).

## Review Feedback

Each PR observation also reads what people said: review threads on lines and
files, review summaries, and conversation comments, with each reviewer's
state (requested changes, approved, commented, or asked and waiting). It is a
read; nothing is written back. `PullRequestFeedback` is stored as the task's
immutable `pull-request-feedback` artifact, and `ReviewRollupRecord.feedback`
keeps a summary the card reads without the artifact: the artifact id, a
digest, the unresolved thread count, the discussion count, the reviewers, the
account that read it (`viewer`), and the platform's time of the person's latest
comment and of anyone else's (`lastViewerCommentAt`, `lastOtherCommentAt`),
which decide whose turn it is.
An unchanged reading keeps its artifact; a read that fails keeps the last
reading of the same PR, and the PR status still records.

Review threads (GitHub) and discussions (GitLab) are read a page of 100 at a
time, up to five pages, so the newest are read too; a GitHub conversation is
its last 30 comments.

What is kept is what a reader sees on the platform: HTML comments outside code
and invisible characters (zero-width, direction marks and bidirectional
controls, and tag characters), which both platforms hide, and comments a
maintainer minimized are left out, and a bot's conversation comment (a
deployment or coverage report) is not feedback; a bot's review threads are.
Check and workflow names are stored without invisible characters too. An agent
is sent the text the Review tab shows, never markup or attributes it hides. A
reviewer that is a bot is marked as one, and is never asked to review again:
the platform ignores such a request. A thread keeps its first
comment and its nine most recent replies. Every body is bounded, and past a
shared budget, open discussions keep their bodies at the bound while resolved
ones keep only their start. Past 100 discussions, open ones are kept first,
then the most recent; a reading that left anything out says so, and the Review
tab links to the rest on the platform. A GitLab diff note written on an earlier
head than the MR's is outdated.

Local Git evidence is collected with the configured `git` executable through
`src/core/git/gitCli.ts`.

Git commands used for PR delivery and evidence include:

```text
git status --porcelain=v2 --branch -z
git rev-parse --show-toplevel
git rev-parse --git-common-dir
git rev-parse HEAD
git branch --show-current
git rev-parse --abbrev-ref --symbolic-full-name @{upstream}
git rev-parse <upstream>
git diff --name-only <base>..HEAD
git diff --name-only
git diff --stat <base>..HEAD
git diff --stat
git rev-list --count <base>..HEAD
git ls-files --others --exclude-standard --directory -z
git reset -q HEAD --pathspec-from-file=-
git add -A --pathspec-from-file=-
git diff-index --cached --raw --no-renames -z HEAD
git commit -F -
git merge --ff --no-edit -m <message> <sha>
git diff --name-only --diff-filter=U -z
git merge --abort
git push --set-upstream <remote> HEAD
git ls-remote --heads <remote> refs/heads/<branch>
```

An interrupted push is reconciled against that exact remote ref and attempted
local HEAD. A ref that still stands at the commit of Task Monki's push before it proves that the push did not
land, so it is `FAILED` and can go again. Any other differing or unreadable ref remains `AMBIGUOUS`. The next explicit
delivery action performs the same read-only check before local auto-commit,
GitHub preflight, or push; it never retries from persisted intent alone.
Unchanged ambiguous observations reuse the existing publication record.

A GitHub repository's push and `ls-remote` go to `https://github.com/<owner>/<repo>.git`
(or the loan's first address), never to an SSH remote.

## Delivery Creation Flow

`Create draft PR` opens a dialog before calling
`TaskManagerService.createPullRequest(...)`. It holds the title, which begins as the
task's title, and the description, which begins as the host proposes it
(`readPullRequestDescription`, below). Both are the person's to change, and the
description goes out exactly as it stands there. Imported work also
requires a target branch, separate from its review comparison. A failed request
keeps the dialog inputs for retry. A closed dialog keeps each field that the person
changed until the pull request is created or the app closes. `Push update`
calls the same service path. The service path means "make
GitHub delivery current for this task branch."

Before each step that commits on this computer, the page reads `readPendingCommit`: the
files, the proposed message, whether a current review read exactly these files, and `seen`,
which names the last commit and the tree of the files. The person's choice goes to
`createDeliveryCommit` with that `seen`. If a file that is not left out changed since, the
host answers `CONFLICT` and commits nothing. The step then goes on with `committed: true`,
and refuses with the same words where uncommitted files came meanwhile, so nothing unseen
is pushed. The paths that were left out are in the Git snapshot (`leftOut`). Its counts,
its status, its fingerprint and its tree leave them out, and the diff still shows them. A
path leaves the list when a commit holds its file.

```text
TaskDetail.onCreateDraftPr
  -> ops.readPendingCommit({ taskId })
  -> ops.readPullRequestDescription({ taskId })
  -> CreateDraftPrModal
  -> ops.createDeliveryCommit({ taskId, commit })     where files are not committed
  -> ops.createPullRequest({ taskId, title, description, baseBranch, committed })
  -> TaskManagerService.createPullRequest(...)
  -> createPullRequestUnlocked(...)
```

The proposed description (`buildPullRequestBody`) has these parts, and leaves out one
that has nothing to say:

1. The issue: `Closes #N`.
2. What changed and why: the final words of the completed turn that changed the most
   lines, without the answers to a review request. A link to a file becomes the file's
   name, and the worktree's place on this computer is removed.
3. **Checks**: how many findings are open in the agent review, only while that review is
   of the present code. Test results that an agent reports are no check.
4. The last line, "Created with Task Monki".

If the repository has a template, the template is the text. The summary goes under its
heading for it, such as Summary or Description, and else over the template. The template
asks for its own checks, so part 3 is left out. `readPullRequestTemplate` reads it from
the worktree's recorded base commit, as text of at most 32 KB. On GitHub it is
`pull_request_template.md` or `.txt` in `.github`, the root or `docs`, in that order and
in any case. On GitLab it is `.gitlab/merge_request_templates/Default.md`. A template that
cannot be read gives the standard text.

A description has at most 60,000 characters. The host refuses a longer one before it
commits or pushes. A runner writes the description itself, so a runner task's dialog
shows no text.

Backend flow:

1. Load the task.
2. Block if a task-owned implementation or review run is active.
3. Require a worktree.
4. If an earlier publication is still `PUSHING` or `AMBIGUOUS`, compare the
   exact remote ref
   with its recorded local HEAD. Adopt the matching ref, allow an explicit
   retry only when the ref is absent, and block an ambiguous mismatch.
5. Refresh Git evidence.
6. If a managed worktree is dirty, create a delivery commit, or refuse where the person
   already decided on one (`committed`). Reject a dirty external checkout; its owner must
   commit outside Task Monki.
7. Check the latest branch publication.
8. If no pushed publication exists for current `HEAD`, record `PUSHING` with
   the exact remote, branch, and HEAD before publishing the branch.
9. Assert publish readiness with `assertPublishReady`.
10. Normalize the requested PR title, falling back to the task title.
11. Write the PR body artifact: the person's description, or the proposed one.
12. Record `PR_CREATE_REQUESTED`.
13. GitHub's open pull requests of the branch name an existing one, or
    `POST .../pulls` opens a new draft PR with the normalized title.
14. One GraphQL read of the pull request and its checks normalizes PR, CI,
    review, and merge evidence.
15. `SqliteTaskStore.recordPullRequestSync(...)` stores all evidence records.
16. If GitHub reports an open PR, Task Monki transitions the task to
    `IN_REVIEW`.

The whole flow runs in one loan for the delivery (`DELIVER`). Without a link,
nothing is pushed or opened, and the step says "Connect GitHub to deliver." Its
commits name the person as their own Git does. Where Git names no one, the step
asks for a name and email once, keeps them, and goes on.

The edited title applies only when a new PR is opened. If an open PR exists
for the task branch, Task Monki reuses the observed PR and does not rename it.

`assertPublishReady` requires:

- a Git snapshot exists
- status is not `DIRTY`, `CONFLICTED`, `DIVERGED`, `UNAVAILABLE`, or `UNKNOWN`
- for managed worktrees, `commitsAheadOfBase > 0`
- for managed worktrees, `committedDiffFileCount > 0`

Dirty managed worktrees are allowed at the user action level because the backend first
creates a delivery commit. Conflicted, diverged, unavailable, and unknown states
are blocked. Managed tasks also require a committed diff.

### Pushes the person makes

Two refusals are known before a push. The delivery stops after the commit and
only its check records why (`GitHubRepositoryRecord.status`, with the reason as
its error): nothing was tried, so there is no branch publication, no failed push
on the task page, the board, the Inbox or in History, and no health warning. The
task reads as any committed work that is not pushed.

- `FORK`: before the first push, `origin` is another repository than the task's
  issue's, or the host calls it a fork (`isFork`). The pull request would open in
  the fork itself. It holds for as long as the folder delivers to that repository.
- `LFS_FILES`: the paths the push changes hold Git LFS files. They are read from
  the branch's head on the remote by Task Monki's own records, else from the
  task's recorded base, never from refs in the checkout, which an agent can move.
  It holds for that commit until it is pushed. Once the remote branch holds the
  commit, because the person pushed it, the delivery goes on.

PR Status then says the reason with the push command (`pushYourself` in the
renderer's model) in place of Create draft PR, or beside Push update, which waits
with that reason. Before a pull request exists, it shows the command too where
the folder is on no Git host, and while its host is not connected, with Connect
in Create draft PR's place. The command stands only while the branch holds
commits that are not pushed and the worktree is clean. While it stands, the page
reads the task's Git again as the person comes back to the window.

A push that GitHub itself refuses is a failed push. For a workflow file the
person's access may not change, its words name the file (`pushRefusal`): "Your
GitHub access can't change .github/workflows/ci.yml. Push it yourself."

## Delivery By A Bot

A bot hands in a change that it read (`deliver_task`). `BotDelivery` then does the first step that is missing, one at a
time in each project: commit, push with the pull request, ready for review, merge. It uses the service methods of the
buttons above, with the Git host access lent as for a press, and has no other way out of this computer.

- A step needs a right of the person (`mayAct`) or their press on its card. Without one the card "Push … and open a pull
  request?" waits in the bot's chat. A project without a Git host has "Keep …?" in its place: it commits the work on its
  branch and marks the task as done.
- The right, the lead and the change are read again right before the push, the new pull request and the merge. A change
  that is another one than the bot read is not handed in any more.
- Before a merge the pull request is read anew with all of its comments, the newest base from the Git host, and what the
  account may do. A comment list that could not be read stops it, although the records keep the last one. "Mergeable" is
  no proof that the branch has the newest base: GitHub says it of a branch that is behind, unless the project asks for
  more. `mergeBlockers` then names every reason that speaks against it, and what is not known is one.
- `BotAutopilot.next` asks what is due after everything that happens (`BotDelivery.due`), and the records alone answer. The
  Git host is asked about a merge when a fact changed, once a minute while its base has to move, and after five minutes
  without a check. A reason that lies in the change itself is not asked about again.
- `PR_MERGE_REQUESTED` carries the bot's id where the app merged by a right, and none for a press of the person.
- The person's press for several (`mergeReady`) covers the changes that it showed. It merges them in their order, waits
  for the checks of the next one, and ends at the first that does not pass.

## Linked tasks

A task opened from an issue names the issue's repository explicitly in its
API calls, and delivers to that repository itself. A loan covers that one
repository, so a checkout whose `origin` is a fork is refused before anything
reaches the host, on GitHub and GitLab alike (`FORK`). The
proposed description starts with `Closes #N`, which the person can change there. Where the
host writes the description, the dialog offers "Add “Closes #N” to the description", and
without it the description starts with `Related to #N`.

A task opened from a pull request never creates one. Its PR Status reads the
linked pull request by number. Push update publishes local commits to the pull
request's own branch with `git push --force-with-lease=refs/heads/<branch>:<last
seen head> -- <remote> <sha>:refs/heads/<branch>`: same repository only, the
remote's single push URL naming it, fast forward from the last seen head only,
no upstream change, hooks off. A fork pull request offers no Push update; while
the worktree holds work the pull request does not, the card states "Task Monki
does not push to forks". After a push, PR Status waits up to about six seconds
for the platform to report the pushed head before it records the pull request.
A read that fails after a push that landed does not fail Push update: the pull request on record stands, the read's failure is recorded
on its own (`GITHUB_SYNC_FAILED`), and the card says the pull request was not
read since the push.
A push the lease refuses, like any push the remote refuses for commits the
branch lacks, records "Remote branch has newer commits". While the pull request
was last read before the refusal, those commits are unread: the step is
Refresh, under Push failed, since bringing in the recorded head would merge
only what the worktree holds. One read ends that step. Once Git is measured
against the head read (an opened pull request's branch always is; a task's own
branch once its upstream is that head), Git decides what is left: Pull changes
while the branch lacks it, Push update once the worktree holds it. A task's own
branch whose upstream was not fetched brings the head in with Pull changes,
which moves no remote-tracking ref: once the worktree's head moves past the
refused one, the step is Push update.

`PR_NEWER_COMMITS` and a rewritten pull request the worktree has no commits of
its own against (headline "PR rewritten") offer Sync branch, the lead action;
it is disabled while the worktree has changes. Git evidence for these tasks measures
the branch against the observed pull request head, so ahead, behind and
diverged are exact. Without a recorded snapshot, the card offers Refresh only.

## Refresh Flow

For an unlinked external checkout, Refresh performs read-only PR discovery.
The match must identify the exact repository and branch. Forks, ambiguous
results, incomplete identity, and lookup failures cannot prove that no PR exists.
Creating a PR checks for an existing match before publication. A match retains
its target branch. If the local HEAD is newer, the same action publishes the
update; discovery alone does not complete that action.

External publication requires clean, current Git evidence and one verified push
destination in the selected repository: the remote has one push URL, and it
names the same platform, host and path. It pushes the verified commit to
the exact branch ref without changing upstream configuration or publishing tags.
The publication record retains the destination URL, without the user and
password an https URL can carry, for uncertain-push reconciliation, which
checks the remote's configured URL when it names the same destination. Every
publication record, a managed task's included, stores its error with
credentials redacted (`recordablePublication`), so a push error reads without
them in PR Status and History.
A new imported-work PR requires an explicit target branch. Task Monki verifies
that branch in the selected GitHub repository before publication. The request
does not change the checkout's stored comparison or existing review evidence.
`HEAD` and commit comparisons remain valid, including comparisons with no diff.
GitHub checks the new PR's diff against its target. Managed tasks retain their
existing committed-diff requirement.

If creation fails after a successful push, the publication remains recorded.
An explicit retry can create the PR without repeating that push.

`Refresh` calls:

```text
TaskDetail.onRefresh
  -> ops.refreshGitHub({ taskId })
  -> TaskManagerService.refreshGitHub(...)
  -> GitHubService.viewPullRequest(...)
```

A read of the task's own pull request holds no other step: the host asks
GitHub outside the task's action lock, so Stop, an answer to the agent and a
message never wait on it or are refused by it, and the page holds none of its
steps for it. Only the record is ordered: a reading another step recorded while
the read was under way is newer, and the read is dropped for it. A task opened
from a pull request, or an imported checkout, reads its worktree with the pull
request; that read holds the task's steps, as any delivery step does.

As a task whose own pull request is not merged opens, its page takes the same
read once, when Refresh could go and the last
reading is at least five minutes old (`PULL_REQUEST_OPEN_READ_AGE_MS`). A page
opened again sooner reads nothing and records nothing. The read is asked once
the page has settled: a page closed or moved to another task before then asks
nothing, and a read already asked runs to its end. The record's Refresh shows
it as its own.

Refresh requires a worktree and an already linked PR number or URL. It does not
create a PR. It records fresh PR, CI, review, and merge evidence. Successful
refresh does not show a transient success toast; the updated timestamp and
evidence are the confirmation. On failure it records `GITHUB_SYNC_FAILED` and
surfaces the error through the app shell. Each failed read since the last one
that landed holds the next one longer: a minute after the first, doubling to at
most four, to the whole minute (`pullRequestRefreshHold`, from the recorded
failures). Core refuses Refresh, and a Push update that has nothing to push,
until then without asking GitHub. The card disables Refresh
with the same time ("Next read at 4:02 PM"). A read that lands ends the hold.

An interrupted refresh leaves the last complete snapshot intact. Startup does
not repeat the read-only request automatically; the user can run Refresh again.
By contrast, startup does reconcile unfinished publication and PR creation:
the remote branch ref is inspected for a recorded `PUSHING` attempt, and
the branch's open PR may be adopted after `PR_CREATE_REQUESTED`, both with the access a refresh borrows. Startup never
pushes a branch or opens a pull request.

## Failing Check Investigation Flow

`Fix checks` appears only when the selected PR Status state is
`CHECKS_FAILED`. This is stricter than reading the latest CI rollup alone:
terminal and freshness states win first, so stale, diverged, or locally
unpublished work never inherits a failure investigation action from non-current
check evidence.

```text
selectedStatus === CHECKS_FAILED
ciRollup.status === FAILING or BLOCKED
```

Clicking it writes nothing to the platform. It first reads the end of each
failing log from the platform (`readPullRequestCheckLogs`), once for the head's
failed checks as their pages stand, so logs the Fix checks step already read are
reused, then sends the request as a message to the task's main chat, whose agent
does the work (`CHAT.md`). On an imported checkout or an opened pull request
without a turn, that message opens the first one. A log read that fails leaves the
agent each check's link.

```text
TaskDetail.investigateFailingChecks
  -> ops.readPullRequestCheckLogs({ taskId })
  -> buildFailingChecksInvestigationPrompt(view, provider, { entries, boundary })
  -> ops.sendChatMessage({ taskId, chatId: taskId, id, text })
```

The prompt includes:

- PR number
- PR URL when available
- head SHA
- branch and base
- failing check names, workflow, state, event, timestamps, and link
- the end of each failing log that was read

Everything from the branch on is quoted as data between boundary lines that
carry a value new to each request.

If no turn of the task ended yet and the task is not existing work before its first
turn, the button is disabled with:

```text
The agent has not finished a run yet.
```

## Stored Evidence Normalization

`GitHubService.parsePrView(...)` splits one GitHub observation into four
Task Monki records:

```text
PullRequestSnapshotRecord
CiRollupRecord
ReviewRollupRecord
MergeSnapshotRecord
```

PR status mapping:

```text
mergedAt exists or state == MERGED -> MERGED
state == CLOSED                   -> CLOSED_UNMERGED
state == OPEN and isDraft         -> OPEN_DRAFT
state == OPEN and not draft       -> OPEN_READY
otherwise                         -> UNKNOWN
```

CI detail mapping uses each check's bucket first, as GitHub's state maps it:

```text
pass     -> passed
fail     -> failed
pending  -> pending
skipping -> skipped
cancel   -> canceled
```

If only rollup state is available:

```text
PENDING / QUEUED / IN_PROGRESS / WAITING / REQUESTED -> pending
SUCCESS / PASSING / PASSED                           -> passed
SKIPPED / NEUTRAL                                    -> skipped
CANCELLED / CANCELED / CANCEL                       -> canceled
FAILURE / FAILED / ERROR / TIMED_OUT / ACTION_REQUIRED -> failed
unknown                                              -> pending
```

CI rollup status:

```text
0 checks or only skipped checks -> NO_CHECKS
any failed                      -> FAILING
any canceled                    -> CANCELED
any pending                     -> PENDING
otherwise                       -> PASSING
```

GitHub review status:

```text
reviewDecision APPROVED          -> APPROVED
reviewDecision CHANGES_REQUESTED -> CHANGES_REQUESTED
reviewDecision REVIEW_REQUIRED   -> REQUESTED
otherwise                        -> NOT_REQUESTED
```

GitLab review status:

```text
requested_changes (merge reason or a reviewer's state) -> CHANGES_REQUESTED
approved, no approvals left, at least one approver     -> APPROVED
approvals left, or merge reason not_approved           -> REQUESTED
otherwise                                              -> NOT_REQUESTED
```

A project without approval rules reports itself approved with nobody in
`approved_by`, which is not an approval. The GitLab review record carries no
`reviewDecision`: GitLab's merge reason changes from one reading to the next
while the review stands, so it is merge evidence.

Merge status. `mergeable` reports only Git conflicts, so GitHub's merge state
decides; a draft, or a PR held by branch protection (required reviews, checks
or resolved conversations), is not mergeable yet for reasons its own evidence
states, and only conflicts or a branch that must be updated block it:

```text
mergedAt exists                          -> MERGED
state == CLOSED                          -> CLOSED_UNMERGED
state == MERGED                          -> MERGED
mergeStateStatus CLEAN/HAS_HOOKS/UNSTABLE -> MERGEABLE
mergeStateStatus DIRTY/BEHIND            -> BLOCKED
mergeStateStatus DRAFT/BLOCKED           -> NOT_MERGED, or BLOCKED when mergeable == CONFLICTING
mergeStateStatus UNKNOWN                 -> UNKNOWN
no mergeStateStatus                      -> from mergeable: MERGEABLE, BLOCKED (CONFLICTING), UNKNOWN, else NOT_MERGED
```

GitLab reports the first reason an MR cannot merge in `detailed_merge_status`,
which `gitLabMergeReason` in `src/shared/pullRequestActions.ts` classifies once
for the adapter and the record alike. `mergeable` is MERGEABLE; `checking`,
`unchecked`, `preparing` and `approvals_syncing` are COMPUTING; reasons the
draft, review or check evidence states, or that a person settles on GitLab
(`draft_status`, `not_approved`, `requested_changes`, `ci_must_pass`,
`ci_still_running`, `discussions_not_resolved`, `not_open`, and the policy
checks) are NOT_MERGED; a conflict, a needed rebase or a lock is BLOCKED; a
reason GitLab adds later is UNKNOWN. The record's Merge gate names each
NOT_MERGED reason no other gate states: `not_approved` "Needs approval",
`status_checks_must_pass` "Waiting on status checks",
`security_policy_pipeline_check` "Waiting on security policies", `merge_time`
"Waiting on merge time", a missing issue reference the project requires "Needs
an issue reference", and `title_regex` "Needs a matching title". `not_open`, and
the reasons the draft, reviews, checks or threads state, get no Merge row.
Because GitLab names the draft first, a reviewer's own `requested_changes`
state also makes the review CHANGES_REQUESTED. A `locked` merge request, which
GitLab is merging, reads open.

The head pipeline's own status is one more `Pipeline` check whenever no listed
job reads the same: the jobs read leaves out trigger jobs, stops at its first
100 and can fail, so a pipeline that failed or still runs never reads as
passing, and one that exists never reads as no checks. Its link is the
pipeline's, so it has no log and no re-run. A merged-results pipeline
(`refs/merge-requests/<iid>/merge` or `/train`) is evidence for the merge
request's head.

The check counts cover every check; at most 80 check detail rows are stored,
failures first, so a failure past that limit is still counted and listed.

## Completion Policy Coupling

This is separate from PR Status rendering but must stay consistent with it.

When any non-`UNLINKED` PR snapshot is recorded for a local-style task:

```text
LOCAL_ACCEPTANCE    -> MERGED
ARTIFACT_ACCEPTANCE -> MERGED
MERGED              -> MERGED
MERGED_AND_VERIFIED -> MERGED_AND_VERIFIED
MANUAL              -> MANUAL
```

PR sync must not downgrade stricter or explicit policies.

Auto-completion from PR sync only happens when the task policy is satisfied:

```text
MERGED:
  merge.status == MERGED

MERGED_AND_VERIFIED:
  merge.status == MERGED
  ci.status == PASSING
  ci.pullRequestNumber == merge.pullRequestNumber
  ci.headSha == merge.headSha
  pullRequest.number == merge.pullRequestNumber
  pullRequest.headRefOid == merge.headSha

MANUAL:
  never auto-completes from PR sync

LOCAL_ACCEPTANCE / ARTIFACT_ACCEPTANCE:
  normally promoted to MERGED when a linked PR is recorded
```

`TaskManagerService.transitionTask(... DONE ...)` enforces the user-initiated
backend guard:

```text
MERGED or MERGED_AND_VERIFIED:
  merge.status == MERGED

MERGED_AND_VERIFIED:
  ci.status == PASSING
  ci.pullRequestNumber == merge.pullRequestNumber
  ci.headSha == merge.headSha
```

Finish renders the matching requirements:

```text
LOCAL_ACCEPTANCE:
  Review <state> | Tree <state>

MERGED:
  Review <state> | Tree <state> | Merge <state>

MERGED_AND_VERIFIED:
  Review <state> | Tree <state> | Merge <state> | Checks <state>

MANUAL:
  Review <state> | Tree <state>
```

For merge-gated policies, `Mark done anyway` is not allowed to bypass a missing
merge. For verified policies, failing/non-passing GitHub checks block `Mark
done`.

## View Model Priority

`buildPrStatusViewModel` chooses one `PrStatusKind` in this order:

```text
1.  NO_PR
2.  MERGED
3.  CLOSED_UNMERGED
4.  BRANCH_DIVERGED
5.  STALE
6.  LOCAL_NOT_PUSHED
7.  PR_NEWER_COMMITS
8.  CHECKS_FAILED
9.  CHECKS_PENDING
10. CHECKS_CANCELED
11. NO_REQUIRED_CHECKS
12. GITHUB_CHANGES_REQUESTED
13. GITHUB_REVIEW_WAITING
14. READY_TO_MERGE
15. MERGE_HELD
16. DRAFT
17. OPEN
18. UNKNOWN
```

Terminal PR states win over freshness, checks, review, and ready state.
Freshness wins over checks because stale or diverged evidence may not describe
the current local branch.

## Full Render Matrix

The examples below use the real labels and action names from the current UI.
`[refresh]` is the icon-only refresh button. Its tooltip names it
(`Refresh pull request`, or `Refresh merge request` on GitLab); while it is
disabled, its reason stands beside it in place of the time.

### NO_PR, no worktree

```text
PR Status
o No PR
A worktree is required before a draft PR can be opened.
```

No action is shown because `canCreateDraftPr` is false.

### NO_PR, Git not inspected

```text
PR Status
o No PR
The changes were not read yet
[Create draft PR disabled]
```

### NO_PR, clean/no task diff

```text
PR Status
o No PR
No changes yet
[Create draft PR disabled]
```

### NO_PR, dirty task changes

```text
PR Status
o No PR
[Create draft PR]

Create draft PR dialog
3 files will be committed, 2 of them new   [View files]
PR title: <task title>
Description: <proposed description>
[Cancel] [Create draft PR]
```

The page commits those files, and the backend publishes the branch and creates or finds
the draft PR. The dialog's title and description are used only if a new PR is created.

### NO_PR, committed task diff

```text
PR Status
o No PR
[Create draft PR]

Create draft PR dialog
PR title: <task title>
Description: <proposed description>
[Cancel] [Create draft PR]
```

Backend publishes the branch and creates or finds the draft PR. The dialog's
title and description are used only if a new PR is created.

### NO_PR, conflicted

```text
PR Status
o No PR
The branch has Git conflicts
[Create draft PR disabled]
```

### NO_PR, diverged or behind remote

```text
PR Status
o No PR
The branch and its remote both changed
[Create draft PR disabled]
```

### NO_PR, Git unavailable or unknown

```text
PR Status
o No PR
Git could not read the worktree
[Create draft PR disabled]
```

### NO_PR, publication already pushing

```text
PR Status
o No PR
Pushing
[Create draft PR disabled]
```

### NO_PR, retryable publication failure

```text
PR Status
o No PR
Last push failed. Push again, or see what Git said.
> Details
[Create draft PR]
```

### NO_PR, remote has newer commits

```text
PR Status
o No PR
Remote branch has newer commits
[Create draft PR disabled]
```

### DRAFT

```text
PR Status                         Jul 2, 10:56
o Draft PR
#82 Refresh auth token
[refresh]
```

Tone: `info`. A pull request without checks, as in a repository without CI,
leaves the headline to its review and draft state; the record's Checks row
reads None.

### OPEN

```text
PR Status                         Jul 2, 10:56
o Open PR
#82 Refresh auth token
[refresh]
```

Tone: `neutral`.

### LOCAL_NOT_PUSHED, dirty worktree or local head newer

```text
PR Status                         Jul 2, 10:56
o Changes not pushed
#82 Refresh auth token
[Push update]
```

A freshness state's title says what moved, so its step carries a fact only
when it adds to the title: how many files Push update commits first ("2
uncommitted files"), a merge Git stopped on that Push update finishes ("Merge
in progress"), answers not pushed yet ("Codex answered 1
comment"), a failed or unconfirmed push's error, a rewrite ("No commits of its
own") and a fork.

### LOCAL_NOT_PUSHED, retryable publication failure

```text
PR Status                         Jul 2, 10:56
o Push failed
#82 Refresh auth token
Push again, or see what Git said.
> Details
[Push update]
```

The record keeps what Git printed, and `pushProblem` reads it for every surface: one sentence with what helps,
and Git's words for Details alone. A stored sentence of Task Monki's own stands as it is. The card says a failure
once: the button that pushed does not repeat it, and only a dialog without that title says "The push failed."
A push whose result is not known reads "Push unconfirmed" and "Push again to find out.", until a reading of the
remote settles it.

### BRANCH_DIVERGED, local and PR both changed

```text
PR Status                         Jul 2, 10:56
o Branch diverged
#82 Refresh auth token
[Pull changes]
```

No push action is shown.

### Push failed, remote has newer commits

```text
PR Status                         Jul 2, 10:56
o Push failed
#82 Refresh auth token
Remote branch has newer commits
[Refresh]
```

No push action is shown. After a refresh reads the new head, the step is Pull
changes, then Push update once the worktree holds that head or its own head
moved past the refused one, since Pull changes moves no remote-tracking ref. A
failed or unconfirmed push takes the error tone, as on the board.

### PR_NEWER_COMMITS

```text
PR Status                         Jul 2, 10:56
o PR has newer commits
#82 Refresh auth token
[Sync branch]
```

A task opened from the pull request syncs its branch; a task's own pull
request offers Pull changes instead.

### STALE

```text
PR Status                         Jul 2, 10:56
o Checks out of date
#82 Refresh auth token
[Refresh]
```

Stale means at least one recorded CI, review, or merge head SHA does not match
the current PR head SHA. The card does not render check details or failure
investigation actions from stale check evidence.

A pull request read older than Task Monki's own push of the worktree's head is
stale too ("PR not read since the last push"), never `PR_NEWER_COMMITS`: the
read is behind, not the worktree. Refresh ends it.

### CHECKS_FAILED

```text
PR Status                         Jul 2, 10:56
o Checks failed
#82 Refresh auth token
[refresh] [Fix checks]
Checks 6
  > lint-and-test  Failed   3m
  > build          Failed   2m
  > docs           Skipped
  > typecheck      Passed
```

Tone: `error`. `BLOCKED` CI also renders as `Checks failed` and keeps the same
investigation action when it is the selected PR Status state.

### CHECKS_PENDING

```text
PR Status                         Jul 2, 10:56
o Checks pending
#82 Refresh auth token
[refresh]
Checks 3
  > build  Pending
  > test   Pending
  > lint   Passed
```

Tone: `action`. The headline dot pulses.

### CHECKS_CANCELED

```text
PR Status                         Jul 2, 10:56
o Checks canceled
#82 Refresh auth token
[refresh]
Checks 1
  > deploy-preview  Canceled
```

Tone: `action`. Canceled checks are distinct from failures but still block
ready-to-merge status.

### NO_REQUIRED_CHECKS

```text
PR Status                         Jul 2, 10:56
o Checks skipped
#82 Refresh auth token
[refresh]
Checks 2
  > docs-only  Skipped
```

This renders only when `ciRollup.status == NO_CHECKS` and the total check count
is greater than zero. The record's Checks row states the counts, and opens into
a row per check when the platform returned them.

### GITHUB_CHANGES_REQUESTED (Changes requested)

```text
PR Status                         Jul 2, 10:56
o Changes requested
#82 Refresh auth token
alice requested changes, 3 unresolved threads
[Address comments] [refresh]
```

Tone: `action`. This is GitHub review evidence, not Task Monki agent-review evidence.

The feedback line, on any open PR whose feedback was read with it, says who
requested changes, who it waits on and how many threads are unresolved;
approvals are left to the review state. `Address comments` appears while an
unresolved thread, or a review requesting changes, was not sent to the agent
since anyone else last wrote on it: it adds those to the review request and
opens the Review tab's request sheet. Nothing is sent until the person sends
it there. It leads the panel after Fix checks, Sync branch and Push
update, and the panel lists what it would send, one row per comment that opens
its thread in Review.

The state follows whose turn it is (`reviewTurn`). It is the author's while a
reviewer's request or an unresolved thread stands unanswered. It is the
reviewers' once the person wrote after everyone else on the platform's clock,
or asked again every reviewer who requested changes (GitHub shows that reviewer
as requested while the verdict stands): the card reads Waiting for review with
"Waiting on alice", offers nothing, and the Inbox and board raise nothing. A
reviewer's next comment or review hands the turn back. A request for changes the
person made themselves, on a pull request they took on as a task, stays theirs.

### GITHUB_REVIEW_WAITING (Waiting for review)

```text
PR Status                         Jul 2, 10:56
o Waiting for review
#82 Refresh auth token
Waiting on alice
[refresh]
```

Tone: `action`. Also the state of a pull request whose requested changes the
person answered: the fact names who it waits on.

### READY_TO_MERGE

```text
PR Status                         Jul 2, 10:56
o Ready to merge
#82 Refresh auth token
[refresh]
```

Conditions:

```text
PR is open and not draft
CI evidence exists, is PASSING, and matches the PR head
GitHub review evidence exists, is approved/satisfied/not requested/not applicable, and matches the PR head
Merge snapshot is MERGEABLE
Merge evidence matches the PR head
```

Tone: `success`.

The Merge step opens the merge dialog. On GitHub the dialog reads two things
before it offers the merge:

- the person's role on the repository, by their GitHub login;
- the pull request's merge state at that moment.

Merge is enabled only for `write`, `maintain` or `admin`, at the head the
person saw, in `CLEAN`, `UNSTABLE` or `HAS_HOOKS`. Otherwise the dialog hides
the methods, disables Merge and gives one fixed line with Open on GitHub. The
line says that the account needs write access, that GitHub requires an
approving review, that a reviewer requested changes, or that GitHub's rules
for the base hold the merge. A merge GitHub still refuses (403, 405, 409) gets
the same fixed words, never GitHub's text. Task Monki never bypasses a rule.

### MERGE_HELD

```text
PR Status                         Jul 2, 10:56
o GitHub's rules hold this merge
#82 Refresh auth token
[refresh]
```

Conditions: as READY_TO_MERGE, but GitHub's merge state is `BLOCKED` without
a conflict. No evidence Task Monki reads explains it: the rule is one such as
required conversation resolution, a merge queue or a rule on who may push.
GitHub's own page says which. Tone: `action`. GitHub only.

### MERGED

```text
PR Status                         Jul 2, 10:56
o Merged
#82 Refresh auth token
[refresh]
```

Tone: `success`. No create or push action is shown.

### CLOSED_UNMERGED

```text
PR Status                         Jul 2, 10:56
o Closed without merge
#82 Refresh auth token
[refresh] [Create draft PR] [Archive task]
```

Tone: `error`. The old PR snapshot is terminal, but Task Monki may still offer
`Create draft PR` if the current task branch is publishable; `Archive task` is
the task's own way out under a merge policy.

### UNKNOWN

```text
PR Status                         Jul 2, 10:56
o Unknown
#82 Refresh auth token
[refresh]
```

Unknown is the fallback when a PR exists but no higher priority status applies.

## Check Rendering

The record lists the current head's checks in severity order:

```text
failed
canceled
pending
skipped
passed
```

Each row shows the check's state mark, name, status word, run time once it
finished, and a link to its page. The mark carries the tone; the word stays
neutral:

```text
<mark> <name>          <Status word> <run time> <link>
```

The Fix checks step lists up to three failed checks, then how many more
failed. Each row opens the end of its log, read from the platform when a row
is first opened, once per head; a new head's rows start closed. Task Monki does
not store logs.

## Action Pauses

`buildPrStatusActionState` layers runtime pauses over evidence gates. A pause
disables every step that acts on the branch or the platform: Sync branch, Push
update, Pull changes, Update with <base>, Fix checks, Re-run failed, Reply on
GitHub, Mark as ready, Merge and Create draft PR. Refresh stays available except
while a delivery action runs, and Address comments, which only adds to the
request in the Review tab, and Archive task stay available under any pause. A
disabled action states its reason once below the actions, and Create draft also
carries it on its title. While a delivery action runs, the reason takes the
time's place in the record's refresh line; on the card before a pull request
exists, it is stated once, beside Create draft, and the disabled Refresh points
at it (`aria-describedby`).

```text
delivery action in flight (either platform, or local, such as a commit):
  disables Refresh and every step that acts
  disabled reason: Action in progress

agent review starting:
  disables every step that acts; Refresh remains available
  disabled reason: Waits for the review to start

agent review running:
  disables every step that acts; Refresh remains available
  disabled reason: Waits for the review

implementation running:
  disables every step that acts; Refresh remains available
  disabled reason: Waits for the agent

no turn ended yet, outside existing work before its first turn:
  disables Fix checks, Pull changes and Update with <base>
  disabled reason: The agent has not finished a run yet.
```

Review and Finish use the reverse pause relationship:

```text
delivery action running -> Run review stays visible but disabled.
delivery action running -> Finish actions pause during delivery actions.
review running          -> Finish actions pause while review runs.
implementation running  -> Finish actions pause while the agent runs.
```

When review is `NOT_RUN` and another task action pauses review actions, the
`Run review` remains in place, disabled, with the pause reason on
the `tm-actiontitle` wrapper. Do not replace it with dangling explanatory text.

The delivery `Commit` action runs as a delivery action of the page
(`delivery.run`), so PR Status and Finish pause consistently during local delivery
commits.

## Board Card Pull Request

The board card uses `cardPullRequestForTask(task)`, not the full PR Status view
model. A task without a linked pull request has no footer entry. Otherwise the
card shows GitHub's icon for the pull request's state (draft, open, merged or
closed) and its number, and, for an open pull request, one delivery note:

```text
checks failing
checks pending
checks canceled
changes requested
review waiting
checks passing, mergeable
checks passing
```

Projection scalars alone never claim "ready to merge"; that needs delivery
evidence for the current head. "mergeable" needs a ready PR GitHub or GitLab
calls mergeable; a draft with passing checks reads "checks passing". Once the
person answered and the turn is the reviewers' (`reviewTurn`), "changes
requested" reads "review waiting". A note the card's status word already states
is dropped on either platform, so "Checks failed" never sits beside "checks
failing" and "Changes requested" never beside "changes requested". The note
takes no tone: the status word carries it.

A delivery state the person owes a step on carries its facts on the board
summary (`BoardTaskSummary.delivery`, read at request time, never stored): the
failed checks' names, who asked for changes and how many threads are
unresolved, the base a blocked merge waits on, and why the last push failed.
The Inbox states that fact beneath the word ("unit and lint failed", "unit,
lint and 3 more failed", "alice requested changes, 2 unresolved threads",
"Conflicts with main"). Delivery raises nothing while an agent turn runs, since
the turn may be the fix, nor while the pull request waits on its reviewers;
conflicts an agent turn is resolving, as after a merge Git stopped on, raise
nothing until it ends. Once it ends, a merge Task Monki left in progress in a
managed worktree with an open pull request (`delivery.mergeInProgress`) reads
"Changes not pushed" with "Merge in progress" beneath it, the step Push update
finishes; a conflict with no such merge keeps "Git conflicts". The word follows
the Now panel's step order: a push the
remote refused ("Push failed") or one that may have landed ("Push
unconfirmed"), as the publication record says; while a blocker stands, a branch
that diverged from the pull request ("Branch diverged", or "PR rewritten" under
a worktree with nothing of its own) or fixes not pushed ("Changes not pushed");
a base that moved ("Merge blocked", with "Conflicts with main" or "Behind
main"), failed checks, requested changes, then a merge the platform blocks for
another reason. Push update keeps an open pull request open in the projection
while it runs, so the task never reads as having none. Conflicts, failed
checks, a blocked merge and a refused push raise the task's health to error; a
reading that clears one (the conflicts committed, checks passing, the merge no
longer blocked, a push that landed) lowers it to what still stands, so a
delivery that recovered never reads "Delivery needs attention".

A pull request opened as a task that merges on the platform completes the task
under the merge policy between turns, In progress included; a run in flight
holds completion until it ends. In any phase, a worktree that held work the
pull request does not when Task Monki last observed it (uncommitted, unpushed,
diverged or conflicted) keeps the task open: a merge someone else made does not
ship fixes that were never pushed.

Between turns, an open PR's own progress (Branch diverged, Changes not pushed,
Checks out of date) is the task's status word in any phase, so a PR opened as a task,
which starts In progress, reads as the PR card does. A PR rewritten under a
worktree that holds nothing of its own reads "PR rewritten", as PR Status says
it: the board summary carries `pullRequestRewritten`, decided by the same
`pullRequestRewrittenUnder` rule PR Status uses. A merged PR asks nothing more:
its last review decision or check result raises no attention, and the word is
Merged (or Ready to mark done under a manual policy).

Platform times are recorded in the store's canonical form: GitHub reports
`mergedAt` without milliseconds, and an observation is refused at write time
when a value could not be loaded again.

## Evidence Updates And Projection

`SqliteTaskStore.recordPullRequestSync(...)` writes four records and four events:

```text
PR_SNAPSHOT_CAPTURED
CI_ROLLUP_CAPTURED
REVIEW_ROLLUP_CAPTURED
MERGE_SNAPSHOT_CAPTURED
```

`src/core/projection/reducer.ts` updates the task projection from those events.
Merged evidence only changes workflow to `DONE` when the completion policy is
satisfied. A merged PR snapshot by itself may update delivery projection, but
it should not say "Completion policy is satisfied" unless the policy actually
is satisfied.

## Regression Coverage

Core and renderer coverage lives in:

- `src/renderer/model/prStatus.test.ts`
- `src/renderer/model/taskView.test.ts`
- `src/core/storage/SqliteTaskStore.integration.test.ts`
- `src/core/projection/reducer.test.ts`
- `src/core/app/TaskManagerService.workflowPolicies.test.ts`
- `src/core/app/TaskManagerService.reviewPrActions.integration.test.ts`
- `src/core/app/TaskManagerService.remoteWork.integration.test.ts`
- `src/core/github/GitHubService.test.ts`

Important test expectations:

- full PR status card state matrix
- failing checks beat GitHub review waiting
- a merge Git stopped on leads with Push update, offers neither update again,
  and is finished by Push update only once no conflict marker remains
- closed-unmerged PR can offer a replacement draft PR when publishable
- remote-newer push failure blocks delivery mutation
- retryable publication failures remain retryable
- `MERGED_AND_VERIFIED` requires merge plus passing checks for the merged PR head
- `MANUAL` and `MERGED_AND_VERIFIED` policies are not downgraded by PR sync
- merged PR sync auto-completes only when policy gates are satisfied
