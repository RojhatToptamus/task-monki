# Product Workflow

Date: 2026-12-25

Task Monki is a local task execution and evidence system for AI coding work. It
is not just an AI chat UI.

## Product model

1. User creates a task in one repository with a goal, an agent and a model.
2. The task's first message prepares an isolated Git worktree from the branch that is
   checked out. Another local base can be chosen in New task, which then prepares the
   worktree at once, or in the task's menu before the first message. A base that moved
   or went since it was chosen is said, and nothing starts from another one.
3. The selected coding-agent runtime works in that worktree. The person and the
   agent write in the task's chat.
4. Task Monki records provider activity, approvals, Git evidence, GitHub
   delivery evidence, and audit history.
5. User reviews, requests changes, writes more messages, branches from an answer,
   commits, opens a draft PR, or marks done.

## Chats

A task has one main chat, on its Agent tab and on the Chats page. Side chats and
the Preview's chat stand beside it and read a copy of the worktree. A chat can also
start without a task: its agent reads the repository's own folder and answers.
**Make it a task** gives that chat a branch and a worktree, and it goes on there.
It can also start without a project, for an idea that has no code yet. Make it a
task then makes the project first, in a folder that the person names.
Chats without a task are not on the board.

- The Chats page lists every chat of This computer. Chats that wait for the person
  come first, then the others by their last change.
- Cmd+K finds a task, a chat or a Design by its name or by words in it, and does the
  steps of the app with the keyboard. Cmd+N begins a new chat. Both use Ctrl on other
  systems.
- Side chat opens on Overview, Agent and Review once the task's work has begun. A
  question can be about a finding, lines, a file, a section of the walkthrough or a
  pull request discussion. An answer reaches the main chat only when the person puts
  it there: **Add to my message**, or **Add to request** on Review.
- Settings › Agents sets how many agents work at once, whether the computer stays
  awake while they work, whether agents use other chats, and notifications.

`docs/workflows/CHAT.md` is the source of truth for messages, pauses, sessions,
copies, versions and branches.

## Repository context

Each repository has a stable Task Monki ID. Tasks and worktrees reference that
ID; the checkout path is a mutable repository attribute. Moving or reconnecting
a checkout updates the repository record without changing task identity.

Repositories are managed in Settings → Repositories: a table of every
connected checkout with its status and task count, and a row menu to reconnect,
check again, reveal it in the file manager, or disconnect. Nothing there
filters workflow views, counts, or task detail. Adding a repository opens the local folder picker,
validates the selected Git checkout, and stores a new repository record.
Refresh can mark a checkout missing or invalid. Disconnect preserves every
task and evidence record, while repository-dependent actions stay unavailable
until the same repository ID is reconnected to a valid path.

An open row also holds what prepares each **new worktree** of the repository: files of the
person's own folder that Git ignores, such as `.env`, and one command, such as `npm ci`. Only
what the person saved there runs; no file in a repository adds or starts anything. Task Monki
keeps the names of the files, never what is in them.

On first launch, when no repository has been configured, the main workflow area
shows setup instead of an empty board. Setup is one list of what this computer
needs (the repository and Git, then the agents with the rows of Settings › Agents)
and Finish setup. An agent is connected and downloaded there, and a missing Git has its one step.
Only Git is required: a folder and an agent can come later, and New task asks for
them. It stays open until the user explicitly finishes
setup before entering the board and creating tasks; meanwhile New task waits in
its place and says so. Where the platform has a canvas (macOS), a user can enter Designs
without a source repository, because standalone Designs use Task Monki-managed storage. Finishing setup
re-checks Git before the completion flag is saved. GitHub's and GitLab's links are not part of setup: Settings ›
Projects connects them, and the steps that need one say when it is missing. A passively discovered on-demand runtime is startable but is not
labeled Ready until its runtime-owned live check succeeds. Authentication,
account incompatibility, and protocol failure remain distinct states, each
said under the model in its own words. New task and a task offer to connect an
agent that cannot run: its row opens over the page, and what was typed stays. A turn on a
connected agent whose program is missing waits for the download.

New tasks default to the repository used for the last created or imported
task (`selectedRepositoryId` in app settings). The composer selects a
repository by ID and never accepts a repository path as task identity.
Capturing a text-only task is a local operation and remains available when the
selected agent runtime is unavailable; live model resolution is deferred until
the work starts. Attachment-backed creation still requires a runtime/model with
an enabled delivery path for each selected content type. Task Monki validates the
model input types before it adopts the draft.

The New Task composer is a focused modal over the app. Escape, its close button
or a click outside closes it; closing preserves title and description text for
the current app session, while unsubmitted attachment batches are still
discarded. A
successful creation clears the preserved text draft. The Profile dropdown inside
the task and Design composers selects reusable instructions at creation. Existing
tasks and Designs keep their saved instructions when the library changes.

**Start work** creates the task and sends its goal to the agent as the first
message of its chat. **Create task** only creates it. The keyboard shortcut starts
the work. Both take new work and an issue. A pull request and a checkout have one
button: Open or Import. New work needs a description. Its title is optional:
without one, the task stands under the first words of the description until its
agent names it (`docs/workflows/CHAT.md`, "The name").

New Task first asks which repository, from the folders that the person added.
Any folder that is a Git checkout can be added, whatever its remote. The chosen
repository stays chosen. With nothing to list, New Task says so, with Choose
folder.

Settings › Projects holds the GitHub and GitLab rows and one table of the
folders. A folder whose remote is on github.com or gitlab.com delivers there
through the person's link. GitHub's link is the sign-in of GitHub CLI (`gh`) on
this computer, which counts without a step in Task Monki, or an access token
the person pastes, which then goes first. GitLab's is a pasted access token. A
folder on no such host is Local only: its tasks run, review and preview as any
other.

Where Task Monki does not push a task's branch itself, the Overview shows the
command that does (`git push -u <remote> <branch>`) once the work is committed:
for a Local only folder that has a remote, while the folder's host is not
connected (with Connect beside it), and, with the reason, where a delivery would
go to a fork or holds Git LFS files. Those two stop after the commit and offer no
Create draft PR. For Git LFS files it returns once the person pushed the branch.

Refine is a reversible proposal, not an automatic append or overwrite. One
short-lived read-only agent run receives the current title and description.
It also receives the selected downstream model capabilities and supported staged attachments.
The prompt tells the agent not to modify files.
The adapter also applies its provider-native restriction when one is available.
Task Monki grants only the exact selected attachments. It does not grant
app-owned web, MCP, app, dynamic-tool, or approval access for the turn.
An ACP provider can still expose its own tools when its native policy permits them.
The provider process can still use its model transport.
The agent first decides whether repository or attachment inspection can
materially improve the request. Clear, small tasks may use no repository tools;
ambiguous or cross-cutting tasks start in the likely relevant area and broaden
only when inspected dependencies justify it. The run returns a standalone
rewrite plus path-free inspection evidence. Core accepts repository paths and
attachment observations only when they match files that were actually made
available to that run. Task Monki compares repository state before and after the turn.
If the repository changes, Task Monki rejects the result and leaves the changes as evidence.
If refinement fails or its answer cannot be validated, the original request remains unchanged. A notice says why in one sentence and leads to the choice of model.

The composer locks refinement inputs while that run is active, cancels the run
when the panel closes, and accepts a proposal only while its repository, title,
description, target model, and attachment revision still match. Project and
Task Monki instructions remain downstream instructions; refinement does not
copy their generic rules into every task prompt.

## Designs from an existing repository

New Design offers Blank and Existing repository. Existing repository uses a
registered repository and an explicitly selected local base. Task Monki creates
a separate branch and managed worktree. It does not copy primary-checkout edits.
The first turn of a Design checks its browser. Where the browser is missing, the
turn says so in one sentence, and the rest of the app works as before.
A moved base requires a new selection.

The queued brief waits for a valid `preview.yaml`, an application
route and entry path, Preview approval, and required private inputs. Preview
setup uses the same controls as task Preview in the Design canvas, including the
Preview agent, which can draft `preview.yaml` for review. Configuration
and approval open there when required; Preview setup remains available from the
canvas toolbar. The conversation panel contains chat.
The agent can diagnose startup failures after these prerequisites are met.
Application execution and browser inspection require macOS.


The normal Design conversation edits the application's components, routes,
styles, and tests. References remain attachments; repository Designs do not
import them into a standalone `assets/` directory. Ready records the inspected
Git commit, application target, and Preview generation. Failed or canceled
turns keep the previous Ready record. Compose replacement can interrupt its
runtime because it uses one stable project.

External workspace edits require explicit acceptance of the observed changes.
Refreshing Git evidence does not accept them. Changed commits, changed branches,
conflicts, and unfinished Git operations require repair before another turn.

Repository Designs offer Duplicate instead of in-place Restore. Duplicate starts
a fresh branch and worktree at the selected Ready commit, with its saved target.
It has no new Ready record until its own first turn passes inspection.

Archive stops Design runtimes and retains source, history, and managed data.
Archived Designs do not restart Preview. Delete retains repository worktrees by
default and reports their paths. Optional worktree removal refuses unsaved,
untracked, or ignored files. The repository and branch remain available.

## Runtime and model configuration

First-launch defaults, New Task, and Settings use the same runtime/model
selector. Implementation defaults can use every enabled runtime.
Prompt refinement, review, and side chats use one shared read-only support
projection, which offers every ready runtime that has a read-only policy, and
its models. Antigravity has none, so it only works on tasks. A side chat of its
task opens with the agent of new work, and its model menu lists only agents that
can answer there. Its task is reviewed by the agent chosen for reviews in
Settings; without that choice, the review button says where to make it.
The Preview agent is a read-only chat of its own. Settings refuses an agent that
cannot run it as the default.
An unavailable or unauthenticated runtime remains visible with its exact readiness reason.
Reasoning choices come from the selected model's native catalog.

Provider catalogs keep their native scope. Claude model discovery begins only
after the user selects Claude and its current ACP process has no cached catalog.
Loading, failure, and retry remain inside the selector. The adapter reuses the
catalog for that process and invalidates it when the executable configuration,
process identity, or observed authentication state changes.

## Saved views

All tasks is the global workflow view. A board is only a named saved filter over
current tasks, using zero or more repository IDs and workflow phases. Empty
filter lists mean all repositories or all phases. Boards never store task IDs,
own task membership, or carry workflow state. A board color is presentation
metadata used to distinguish saved views in navigation; it does not affect the
filter. Editing or deleting a board does not mutate any task.

The new-task attachment flow accepts any file within its size limits, but for names
that promise secrets. Picked, pasted, and dropped files are copied into an app-managed local
task directory only when the task is created; Task Monki never stores their
original paths or places them in the repository worktree. The composer uses
Chromium's native decoder to re-encode images before submission so embedded
metadata is not copied. A file that is neither an image nor text, such as a PDF, is
never opened by Task Monki: the agent reads it by its path. Codex uses
verified local-image inputs and managed path references. Qualified ACP profiles
use their native text or image blocks.
The composer uses the effective runtime and model projection for each content
type. Negotiated ACP support is the default. A tested provider-local exception
can correct one false capability flag and must show a diagnostic.
Task Monki does not provide a generic extraction pipeline.

Provider delivery is runtime-specific and fail-closed. A restricted Codex
session uses a complete permission profile for the exact worktree and verified
files. The task's network and full-access settings do not change only because
the task has attachments. These settings define provider access, not file
delivery eligibility. In the packaged app, the user's Codex web search, MCP
server, and app choices remain in effect. Enabling those integrations means
trusting them with the task content the agent can provide. Browser development
keeps its separate rule that forces those integrations off.

Files stay renderer-local during editing and cross the trusted boundary in one
bounded batch. A successful task create atomically adopts that batch as one
private immutable task directory. The composer reuses one task-creation token
across retries: if the response is lost after a
durable create, the same request resolves to the already-created task instead
of failing on the consumed draft or creating a duplicate. Changing the request
while reusing that token is a conflict. Only an ambiguous response preserves
the staged batch for an unchanged retry; ordinary failure or cancel discards it. Task
detail shows durable attachment metadata; Debug can show path-free evidence
that the verified bytes were submitted with a provider turn, but never presents
that as proof that the model read or used the file. See
`docs/architecture/ATTACHMENT_LIFECYCLE.md` for limits, delivery, portability,
cleanup, and privacy semantics.

Task records remain bound to exactly one repository ID. Chats, runs, worktrees, Git
evidence, GitHub delivery, and provider sessions resolve through task and
iteration records rather than the new-task default or a saved view.
Switching the default repository never closes or mutates an open task.

## UI priority

The task request appears before execution details. Its description defines the
planned scope. Captured changes show the files and diff that Task Monki observed after a run. These
observations do not prove that every requested behavior works.

Agent commands and test results remain provider reports: telemetry, never
Task Monki's own evidence. GitHub checks identify
their recorded PR and head. Preview readiness does not imply passing tests.
Local completion shows the human decision separately from completion through
the task's GitHub policy.

Screens should prioritize:

1. user action required: approvals, input, permission requests;
2. safety or recovery risk: runtime lost, ambiguous mutation, stale request;
3. verified delivery evidence: Git, PR, checks, reviews, merge;
4. available user actions: start, continue, write a message, review, commit, PR;
5. provider telemetry: plans, items, usage, raw protocol.

Provider telemetry is useful, but it should not visually dominate pending user
decisions or verified local evidence.

## Opening files elsewhere

The menu of a task opens its folder in an editor or a terminal that is installed, copies its
path, or shows it in the file manager. **Open** uses the app that the person used last on this
computer, and **Open with** lists it first, then the editors and the terminals. A file opens
in the editor that was used last. A path is always an argument of the program or the folder
that it starts in, never a part of a command line.

## Issues and pull requests

The task composer's source switch offers New work, Issue, Pull request (Merge
request on GitLab) and Checkout. Issue and Pull request list the open items of
the selected checkout's GitHub or GitLab repository, most recently updated
first. When the checkout has several platform remotes, a menu chooses one;
`upstream` leads, then `origin`. One search field searches the platform and
also takes a link, `#12`, `!12` or `owner/repo#12`; a link or number names one
item, which is chosen. Only github.com and gitlab.com are supported. Lists are
read when the source opens and as the person searches; Task Monki does not poll
or keep a copy.

Reads go through the host's API with a token that the person's link lends for each
read (`gh`'s sign-in or a pasted access token).
A link not connected or expired, an item in another repository, a pull request
chosen as an issue, and an unreachable host each show their reason in the list
with Retry where retrying can help. Task Monki keeps only a pasted token, in the OS keychain.

An issue starts new work. Task Monki reads the issue again when the task is
created and keeps its title, body, labels and ten most recent comments as an
immutable snapshot. The title defaults to the issue's; instructions are
optional. Agents receive the snapshot's text as readers see it, without markup
or hidden comments, quoted with its author and capture time, between boundary
lines named by the snapshot, as data that grants no permission and cannot
change the execution boundary or the person's instructions. Later edits on the
platform do not change what agents read. The Overview's Request shows the
issue's link and its captured text.

A pull request opens existing work. Task Monki reads it, fetches its exact
head (`refs/pull/N/head`, or `refs/merge-requests/N/head` on GitLab) and its
target into the repository's objects without creating a remote, a
remote-tracking ref or FETCH_HEAD, and checks it out in a managed worktree on
a new task branch with repository hooks turned off. The recorded base is the
merge base, so the diff equals the platform's. A pull request whose branch
names begin or end with a space or hold invisible characters cannot be used
("Task Monki cannot use this pull request: a branch name holds invisible
characters."), nor one whose target shares no history with it ("has no common
history with its target branch"). The task opens idle In progress, with the
pull request linked in PR Status. Nothing runs: agent review is available
before any turn, coding needs an explicit instruction, and Preview keeps its
per-start approval. The first message in the task's chat is that instruction;
**Start work** asks for one where the task has no request. Open pull requests only.
A link to an issue or pull request that is closed or merged, and that no task
holds, is not offered; the list says why.

Choosing an issue or pull request that already has a task, including an
archived one or a task that delivered that pull request, offers **Open task**. One
task holds each item; a task branched from it does not hold the item.

A task opened from an issue opens its draft pull request in the issue's
repository. It pushes through `origin`, else through the remote that is the
issue's repository; an `origin` that is another repository, such as a
contributor's fork, is the person's to push.
The description that Create draft PR proposes starts with `Closes #N`, and the person can
change it. The platform closes the issue when the pull request merges into the default
branch; agent completion never does.

For an opened pull request, Refresh records the worktree's evidence first, then
the platform's reading, and fetches the head it read only when the checkout
lacks it, so Git evidence states whether the branch is ahead of it, behind it
or both. Sync branch moves a clean worktree to the newer head: a fast forward, or,
after the author rewrote the pull request, a move that is allowed only while
the branch holds no commits of its own, counting the ones Task Monki pushed. A
rewrite that shares no history with the branch is refused ("has no common
history with this branch"), and each Sync checks the branch names again.
Push update sends new commits to the pull request's own branch, fast forward
only, for a same-repository pull request whose remote pushes to that repository
alone. The push is leased on the head Task Monki last saw, so a branch that
moved or was deleted after its merge is left as it is. A pull request from a
fork stays local. Task Monki's own Git commands in these worktrees (staging,
commits, merges, moves, pushes and review snapshots) run no repository hooks
and skip LFS downloads. A push that did not land, proved by the branch still at
the leased head, is a failed push that is safe to retry; any other uncertain
result follows the existing AMBIGUOUS rules.

**What a push publishes.**

- **The commit.** Every push publishes the commit Task Monki read, never what
  the worktree has out at that moment. That commit:
  - goes to the task's own branch, which must still point at it;
  - for a task's own branch, must build on the task's base;
  - travels without tags.
- **The branch.** Task Monki commits only on the task's branch.
- **The repository.** A managed task's branch goes only to the repository it
  first delivered to:
  - from that repository's own Git directory;
  - through a remote with that one push destination, by the repository's own
    address (an SSH alias is refused);
  - to the address Task Monki verified, not the remote read again;
  - its pull request is opened and found in that repository by name.
- **Hooks.**
  - Task Monki's commits and merges run the repository's hooks.
  - A push to GitHub or GitLab holds the person's token, so it runs no
    repository hook: a hook could read the token.
- **Git LFS.** A push made without the repository's hooks (every GitHub and
  GitLab push) is refused when the change holds Git LFS files, since LFS uploads
  them from a hook.
- **Forks.** A branch is not pushed to a repository its host calls a fork, where
  the pull request would open in the fork itself.
- **Workflow files.** GitHub decides whether the person's access may change a
  path under `.github/workflows/`; its refusal names the file.

## Import existing work

The task composer can attach an existing primary checkout or registered linked
worktree. Import keeps its named branch, files, index, Git configuration, and
external agent sessions unchanged. It creates an idle In Progress task without
starting an agent. A duplicate checkout or repository-and-branch selection offers
to open the existing task, including an archived task. Separate clones remain distinct.

The composer filters checkouts by branch or folder and keeps the selected checkout
visible. Import uses a branch-derived title without requiring a description.
New work still requires a description. Each mode keeps its own text draft.

The comparison preview reads Git without changing the checkout or creating a task.
It shows commit and uncommitted-file counts, with up to 50 commits and 100 file
paths in the change list. Local branch uses the local counterpart of
`origin/HEAD`, then `main`, `master`, or the registered repository branch.
Users can instead choose `HEAD` or enter a local branch or commit.
Clean checkouts remain importable. Git conflicts and unfinished operations block import.
Import resolves the comparison again and rechecks checkout identity and Git evidence
before saving the task.

The selected comparison includes committed, staged, unstaged, and untracked work.
`HEAD` at import time gives a dirty-only starting comparison. Ordinary refresh
keeps that resolved base. Change comparison, in the Review tab's scope menu,
rebuilds evidence and makes the previous review stale. Older evidence keeps its
original comparison.

Run agent review starts detached review directly before the first coding run.
Task Monki checks Git and runtime readiness before entering Review.
**Start work** on an imported checkout asks for an instruction and warns that coding
changes the original files. Request changes and Fix checks supply that instruction
through the same first message. The Review tab offers a review while the task's
latest turn is a completed one.
The first message becomes the goal of the task. A task opened from an issue or a
pull request keeps its own goal: its request, or the linked item.

A new PR requires a separate target branch. A `HEAD` or commit comparison can
remain unchanged. An existing PR keeps its target branch.

Task Monki observes external work on task open, app focus, and manual refresh.
It does not watch files or poll Git. Focus observation pauses during actions,
dialogs, and native pickers. Other editors can change files after observation;
Task Monki rechecks identity and evidence at action boundaries.

Reconnect checkout selects the same repository and branch at a new registered
path. It never creates a missing checkout. Old runs retain their historical
paths, and subsequent coding uses a fresh session after a move.

## Local preview

Preview is independent of task workflow phase and provider-run state. The
Overview card presents the current Preview decision and stable primary route;
the full workspace presents capability approval, selected data scenario,
application/setup evidence, bounded logs, routes, owned data, external
attachments, private-input readiness, cleanup authority, and recovery actions.

Native replacement preserves the current route while a candidate starts and
makes cancellation candidate-only. Compose replacement is a serialized stable
project update with an explicit route-downtime window after activation begins.
**Stop Preview & Delete Data** and managed-resource Reset are intentionally
destructive only for exact Task-Monki-owned runtime/data. Attached dependencies,
producer tasks, external Compose objects, images, build cache, repository
files, and user-owned secret files are never included in that authority.

The [Preview Guide](PREVIEW_GUIDE.md) is the public behavior and recipe
reference. [Preview Architecture](architecture/PREVIEW_ARCHITECTURE.md) is the
canonical lifecycle, security, storage, ownership, shutdown, and recovery
source. Keep product copy and action rules consistent with those documents
rather than adding a second Preview lifecycle here.

## Activity Timeline

The Overview shows the latest entries of this timeline as `History`, and all of
them on request, beside the work. It is a curated task history, not a log viewer.

Activity Timeline should answer what changed, who or what caused it, whether
anything is blocked or stale, and what the next useful action is likely to be.
It is derived from stored Task Monki domain events, task projections, run
records, Git evidence, and GitHub delivery rollups. It must not treat raw
provider text or raw GitHub responses as workflow truth.

The timeline shows the latest bounded window of useful activity in chronological
order with stable absolute timestamps. It must not render relative labels such
as "now" for stored events, because reopening a task should not imply the event
just happened.

A row states what happened, then who recorded it and when. Rows carry no tone
marks: no dots, colored chips, tinted row backgrounds, colored borders, or
repeated status labels. In the full ledger a row's supporting detail is the
concrete evidence itself, such as the reason a run failed, the commit, or the
exact failed GitHub check that blocks PR readiness. It is never advice about
what to do next, which belongs to the Overview's Now panel. Detail stays
collapsed only to keep a link reachable. The Overview's History shows each row
without its evidence: the Now panel and PR Status already state the current
evidence, and repeating it in the log reads as two facts.

Main-history items should be consequence-bearing: terminal implementation or
review outcomes, current active runs, Git state changes, delivery commits,
branch publication results, first PR availability, check verdict changes,
GitHub review decisions, merge outcomes, blocked transitions, stale agent
review state, and recovery risks.

No-op refreshes, repeated unchanged evidence captures, provider protocol
details, raw item traffic, plan and usage telemetry, PR body artifact creation,
and healthy verification pings belong in Debug or supporting evidence surfaces,
not in Activity Timeline.

PR Status remains the current GitHub delivery surface. Activity Timeline can
summarize meaningful delivery verdict changes, but it must not duplicate PR
actions or become a second source of delivery truth.

The renderer should derive both Overview `Activity Timeline` and Debug `Task
activity` from the same task activity model. Overview is a compact projection
of the canonical activity ledger; Debug may show the fuller curated ledger plus
the raw domain-event audit. Do not maintain a second event-to-label switch for
Debug, because delivery/review facts such as exact failed checks, stale
evidence, blocked transitions, and merge state must be interpreted consistently
across surfaces.

## Workflow phases

- Backlog / Ready
  - Task exists and its chat has no turn yet.
- In Progress
  - The agent works, or its last turn left nothing to review: it changed no file,
    was stopped, or failed.
- Review
  - A completed turn left changes that are ready for inspection, review gate,
    acceptance, commit, or PR creation.
- In Review
  - A PR or external review process exists.
- Done
  - Work is marked done locally, merged, or explicitly marked complete.

Task Monki moves a task by its own Git evidence, never by what the agent reports:

- The first turn moves the task to In Progress.
- A completed turn moves it to Review when the worktree differs from the task's
  base. The provider's completion does not move it: the Result shows "Reading the
  changes…" until Task Monki records the turn's Git outcome from the post-run
  snapshot. A failed capture leaves the task In Progress with its changes unknown;
  Move to review captures again and decides, as do the next evidence refresh and the
  next start.
- A turn that changed no file is a normal answer. A task In Progress without a
  change stays there, and the Overview says "No files changed yet".
- A message about finished work (Review, In Review, Done) moves nothing by itself.
  The first file that its turn changes moves the task to In Progress. A request
  from the Review tab moves it as its turn starts.
- A message to an archived task takes it back to the phase it was archived from.
- Side chats, the Preview's chat and agent reviews never move a task.

Other phases such as Blocked, Canceled, or Archived are exceptional states and
should explain what action is needed to recover.

## Main flow

```mermaid
flowchart LR
  Ready["Ready"] --> Start["First message"]
  Start --> Progress["In Progress"]
  Progress --> Outcome{"Completed, with changes?"}
  Outcome -->|Yes| Review["Review phase"]
  Outcome -->|No| Next["Next message"]
  Next --> Progress
  Review --> Gate["Run agent review"]
  Gate --> Passed["Review passed"]
  Gate --> Changes["Needs changes"]
  Changes --> Request["Request changes"]
  Request --> Progress
  Review --> Ask["Message that changes no file"]
  Ask --> Review
  Passed --> Accept["Accept / commit / PR"]
  Accept --> Done["Done or In Review"]
```

## Review workflow

There are two separate review concepts:

- Review phase
  - Task workflow state. The work is ready to inspect or ship.
- Agent review gate
  - Detached AI quality check on the current diff.

Rules:

- Running agent review keeps the task in Review.
- Requesting changes starts follow-up implementation work and moves the task to
  In Progress.
- The previous review becomes stale once the code differs from what it read.
- A stale review can remain visible as context, but its findings are not current
  actions.
- Delivery actions are paused while the task's agent works.
- After the follow-up completes, the task returns to Review. Changed code needs a
  fresh review.
- An agent review also writes a walkthrough of the change, intent by intent,
  which Task Monki checks against the code the review read before keeping it.
  The Review tab reads the change in two modes: the Guide (the walkthrough,
  each intent beside its code) and the Diff (the complete change). A
  walkthrough of earlier code stays as context, never as current; on someone
  else's pull request, none is written until the person asks.
- The Diff can also read the branch commit by commit: each commit's change
  against its first parent, with its message. A commit is history: feedback
  shows at its files' tops, and comments and viewed marks belong to the change
  as a whole, never to a commit.

The detailed source of truth is
`docs/workflows/AGENT_REVIEW_WORKFLOW_LIFECYCLE.md`.

## Action rules

Ready:

- Start work sends the task's goal as the first message of its chat. Other words
  written in the chat's field start the work just as well.
- The first message prepares the worktree on the default base (the current branch).
  If that branch moves meanwhile, the message is not sent and says so.
- A new worktree is then prepared as the person set it up for the repository, once, before
  the message goes out. The chat says "Setting up the worktree" meanwhile, and Stop ends the
  command with everything that it started. A restored worktree is prepared again. The
  command finds the programs that the person's terminal finds: Task Monki asks their login
  shell for its `PATH` once, for at most 10 seconds.
- A file is copied only where Git ignores it in the worktree too, where nothing of its name
  stands yet and where its folder really lies inside the worktree. Otherwise the setup stops
  and names the file.
- A setup that failed holds the message: **Run setup again** uses what is saved then, and
  **Go on without setup** sends the message. In a task opened from a pull request nothing is
  copied or run before the person presses **Run setup**, because a command such as an install
  runs the code of that pull request.
- While the task's agent cannot run, the page offers to connect it in place of
  Start work.
- Choose base… in the task menu opens the base dialog before the worktree exists:
  local branch selection, and detached HEAD when it is the current checkout
  state. Inspection does not fetch or change files.
- Uncommitted source-checkout changes stay excluded. The dialog warns about this
  without inspecting, saving, or transferring dirty state.
- Core resolves the selected branch again before creation. A moved or deleted
  branch requires another selection and confirmation. Recovery does not select
  a new base.
- Before the agent's first turn, Change base… in the task menu opens the same
  base dialog. Choosing another base prepares the worktree again: core removes
  the worktree and its task branch, both still at the old base, and starts a
  new iteration from the chosen one. Uncommitted files, files that Git ignores (by the
  rule of **Remove worktree**) or a commit on the branch refuse it; nothing is discarded. A side chat, review
  or preview is not a turn. Once any agent turn ran, the iteration keeps its
  recorded base: another base needs a new task
  (`worktreeBaseChangeBlocker`).

In Progress:

- Show the active implementation-side run.
- Overview shows a compact run summary and captured local changes. The Agent tab
  shows the main chat: what was said and done, what the agent asks, what waits, and
  the field. See `docs/workflows/AGENT_PROGRESS_OVERVIEW.md`.
- The person can always write. A message is stored first; it then joins the running
  turn, waits with a named cause, or starts the next turn (`docs/workflows/CHAT.md`).
- A native structured question from Codex or an ACP form puts the exact active run
  in **Needs input** and shows its choices or free-text fields. Submit one answer
  to that same run and keep the interaction visible as responding until the
  native protocol confirms delivery or lifecycle cleanup. A normal prose
  question is not a blocking interaction.
- Questions keep native choices, custom answers, and multiple selections. One open
  question that takes free text can also be answered in the chat's field.
  Design's **Decide for me** delegates unanswered choices and preserves completed
  answers. Answered questions appear once in the conversation. Unconfirmed
  delivery remains labelled and never triggers an automatic resend.
- What the person said and answered is the context of a new session and of a review.
  Messages that wait, and those set aside by going back, are not part of it. A later
  explicit correction replaces only a conflicting earlier decision; unrelated
  requirements remain in effect. Provider summaries cannot override user
  decisions. No separate requirements record is stored.
- After a turn that was stopped, failed or lost its agent, the task stays where it
  is. The Overview offers **Continue work**, which sends "Continue" to the chat, and
  **Move to review** where the turn left changes. The
  last row of a failed turn offers the step its cause needs: Continue, Sign in,
  Choose a model, or Use another agent.
- After a completed turn that changed no file, the next step is the next message.
- Do not show review completion actions.

Review:

- Show verified evidence prominently, with PR Status as the primary delivery
  surface.
- Allow Run agent review when no implementation-side run is active.
- Require finished work: the current implementation-side run completed, or it ended in
  Review without changing a file, which leaves the completed work before it as it was.
  Older superseded runs are not valid review sources.
- Keep the Result, the review and the finishing steps after a turn that was stopped or
  failed beside finished work. A failure is said above them with **Continue work**; a
  turn that the person stopped asks for nothing.
- Imported work, and a pull request opened as a task, can start review before
  its first coding run.
- Allow Request changes only when the current review result has actionable
  current findings.
- Allow Mark done and Commit when not paused by an active run or review.
- Create draft PR appears exactly once. While no PR exists it sits with the
  finishing actions when finishing holds the Now panel, and in PR Status
  otherwise; once a PR exists, PR Status owns it and Push update.
- When the agent review asks for action (needs changes, inconclusive, failed,
  stopped, or stale), finishing holds the Now panel even while a PR is open,
  matching the board card's word for the task.
  While the PR lacks work, the panel says so too ("Changes not pushed") and offers Push update
  second, beside the review's step, which stays the main one.
- Treat Mark done anyway as an explicit owner override when review or Git
  evidence is missing, stale, failed, dirty, unavailable, canceled,
  inconclusive, or unresolved.

After a turn the person writes the next message. There is no separate control for
another attempt. An open turn that the agent does not confirm any more stays
`RECOVERY_REQUIRED` until the person presses Stop; that deletes neither the task,
its worktree, nor independently verified results.

In Review:

- Prioritize PR Status: the Now panel holds the pull request's one step (its
  blocker, one fact, the actions that take it); the record column holds the
  pull request itself, with a row per gate (checks, reviews, threads, merge).
- Allow Run agent review as in Review: In Review is Review with a pull request
  open, and the detached review leaves the task In Review.
- For failed checks, list the failed checks with the end of each log on request
  and offer `Fix checks`, which sends the agent the logs as quoted data, and
  `Re-run failed` for a check that may have failed by chance, which runs the
  pull request's own failed runs or jobs again without the agent.
- Allow GitHub refresh actions from the pull request's record.
- Offer failing-CI repair only when the selected PR Status state is
  `Checks failed`; stale, diverged, or locally unpublished work should surface
  its own next action instead. Repair starts implementation-side work, not a
  GitHub state update.
- The person's writes to the platform are explicit steps: `Mark as ready`,
  `Merge` (the head they saw, through a dialog with the repository's methods
  and Delete branch), and `Reply on GitHub` (a reply to each discussion the
  agent answered, Resolve thread, and asking reviewers again). A reply is in
  the person's voice: it starts as "Changed in <head>." only when the agent
  answered Fixed and the thread's file changed since the review, otherwise
  empty, with the agent's own words quoted above it for the person alone and
  Resolve thread unchecked. In the Review tab each open thread can be answered
  in place, and resolved or reopened from its head, and a reviewer can be
  asked again from the pull request's record. Nothing posts on its own or on
  an agent's behalf, and an agent's answer is never posted as the person's.
- On the Review tab, the agent's answer to each item of the person's latest
  request after the review sits on the item's own band, and the item stays
  the person's until they accept the answer: an agent's Fixed never settles
  it. Add to request sends an answered item again as the person's comment on
  its lines, quoting it.
- A branch that moved beside the worktree (`Pull changes`) or a base that moved
  ahead (`Update with <base>`) is merged by Task Monki, which commits
  uncommitted work first. A clean merge waits for `Push update`; when Git stops
  on conflicts in text, the agent resolves the files without Git commands that
  write, and `Push update` finishes the merge once no file holds a conflict
  marker. A file that needs a version chosen (a deletion, a binary, a link)
  undoes the merge, for the person to merge in their editor or Git client.
  Neither update is offered on a fork or in an imported checkout.

Done:

- Show final evidence and completion route.
- Avoid active agent controls unless the task is explicitly reopened.

## Rename

**Rename** in the menu of a task, on its card and on its page, and a double press on the
title of the page change the name of the task where it stands. Enter and leaving the
field keep the new name, and Escape the old one. The task's branch, its commits and an
open pull request keep the names that they have. A name that the person gave is never
changed by anything else. A runner's task cannot be renamed.

## Archive and delete

Task menus expose both archive and delete.

Archive is a non-destructive workflow transition to `ARCHIVED`. It removes the task
from active workflow handling but keeps Task Monki records, evidence, worktree
records, artifacts, provider session references, and links between branched tasks.
Archive is blocked while the task's own run or provider request is active.
The app archives nothing of the person by itself. The one exception is work that a bot led to its end: its folder goes after
seven days, by the same way and with the same guards as **Remove worktree**, and the task is archived after thirty. Its
branch stays. If the person wrote into it after its end, it is theirs and nothing of it goes.
An archived task leaves the board and the Done tab. One line, **Archived**, at the foot of
what is done opens to those tasks. A saved view that names the phase Archived shows them
among the others.
**Archive all** at the head of the Done column archives the finished tasks on this
computer that the column shows, from two on, as the chat list does it for several chats: a
task that an agent works on stays, and one Undo brings all of them back. A runner's task
is archived on its own page.
Nothing of an archived task keeps running: its side chats stop, its preview stops
with its data kept, and its agent's sessions are released.
Archive asks for no confirmation: its toast offers Undo, and an archived task's
menu offers Reopen in Archive's place. Both send `reopenTask`: the host returns the task to the phase it was archived
from, the last `TRANSITION_COMPLETED` into `ARCHIVED`, under that phase's own
guard. A transition out of the archive to any other phase is refused.
Creating a task's iteration requests nothing of the provider, whether it
prepares the worktree, prepares it again, or opens a pull request: such a task
can be archived before its first turn, also when the preparation failed or was
interrupted.

**Remove worktree** in the menu of a task that is done, canceled, archived or merged
removes only the folder on this computer. The task, its chats, its reviews, its commits
and its branch stay, and its preview stops with its data kept. It asks for no
confirmation, because **Restore worktree** in the same place, Undo in the toast, or the
next message brings the folder back at the task's last commit. The task itself stays as
it was, and its history says that the person removed the worktree. An imported checkout
is the person's own folder and is never removed.

Nothing goes that a person could miss. Task Monki refuses, with the names, while the
folder has uncommitted or untracked files, or files that Git ignores. Three kinds of
ignored files do not hold it, because they can be made again or are kept elsewhere:
folders of tools such as `node_modules` and `dist`, caches such as `.DS_Store`, and files
that the repository's own folder has with the same content. If only files that the
person left out of the commits are in the way, the refusal names those, because no page
shows them as uncommitted. Nothing removes a folder by itself.

Delete is permanent and applies only to the selected task. It deletes the
selected task record and Task Monki-owned records scoped to that task: chats and
their messages, task iterations, runs, domain events, artifacts, provider
session/item/plan/usage records, interaction requests, Git snapshots, GitHub delivery
snapshots, pull request/check/review/merge evidence, and worktree records. It
also removes links in other tasks that point at the deleted task. Deleting a
source task never deletes the tasks branched from it; deleting a branched task
never deletes its source or the other branches. If task deletion publishes its
store snapshot but parent-directory synchronization is ambiguous, managed
artifact files are retained until startup reconciles them against durable
artifact records. Reconciliation deletes only unreferenced files matching the
strict Task Monki artifact filename contract; unknown files and directories are
left untouched, while symbolic links and special entries fail closed.

Local worktree removal is explicit and separate from task deletion. It is never
enabled by default, and Task Monki blocks removal when the worktree has
uncommitted, untracked, or conflicted files. Files that Git ignores and that a person
could miss, as **Remove worktree** finds them, are named in the dialog before the person
decides, and go with the worktree. If another one came meanwhile, the host refuses, stops
nothing, and the dialog names it too. External checkouts cannot be removed
through task deletion, even when clean. Deleting a task never deletes the
original repository, remote branch, pull request, commits, Git history, merge
history, or provider remote thread data.

## Finish task actions

- Mark done
  - Moves the task to Done in Task Monki without creating another commit or PR.
    It is only available as the clean local-completion path when the task
    completion policy says the task is complete enough.
  - New tasks start as `LOCAL_ACCEPTANCE`. When Task Monki records a linked PR
    for the task, that task moves to the `MERGED` completion policy. This is a
    task-scoped policy transition, not a provider verdict.
  - PR evidence must not downgrade stricter or explicit policies such as
    `MERGED_AND_VERIFIED` or `MANUAL`.
  - `LOCAL_ACCEPTANCE` remains the local-only path. Mark done records local
    acceptance and does not reinterpret any separately observed PR evidence.
  - For `MERGED` tasks, GitHub merge evidence is a hard requirement. The Finish
    panel should show a Merge requirement and keep Mark done disabled until
    merge evidence is `MERGED`.
  - For `MERGED_AND_VERIFIED` tasks, GitHub merge evidence and passing GitHub
    checks for the same merged PR head are hard requirements before Done.
  - Merged PR evidence may move eligible merge-policy tasks to Done
    automatically. It must not auto-complete `MANUAL` tasks or
    `MERGED_AND_VERIFIED` tasks whose GitHub checks are missing, not passing,
    or passing for a different PR head than the merge evidence. It also must
    not bypass an open or unsuccessful turn of a task In Progress, work in the
    worktree that the pull request lacks, or a running detached review.
- Mark done anyway
  - Moves the task to Done in Task Monki despite missing or non-passing review,
    or Git evidence. It should be styled and confirmed as an owner
    override, not a review action. It must not override a `MERGED` completion
    policy that is still waiting on GitHub merge evidence.
- Commit
  - Secondary/manual delivery step for users who want local Git control before
    publishing or opening a PR.

A person sees a commit on this computer before it is made: its message, which begins as
the task's title, and its files. New files stand first and say **New**. The person can
change the message and leave a file out. The rules are the same wherever a commit starts:

- **Commit** always shows it. **Push update**, **Pull changes** and **Update with <base>**
  show it only when there is something to commit, and then go on.
- **Create draft PR** says in one line what it commits. **View files** shows it and comes
  back.
- The commit holds exactly what the person saw. If a file of it changed meanwhile,
  nothing is committed and the files are shown again.
- A file that was left out stays in the worktree as it is, and stays left out by its path
  until the person puts it back in. It holds no step and is in no count. Only a
  removal of the worktree is refused while it is there. **Commit left-out files** in the task's
  menu shows it again.
- A file that was left out and that no commit has is no part of the change. The Diff shows
  it last, under **Left out**, without a Viewed box and outside the count of files, and the
  Guide leaves it out. The Overview counts the other files and names it under them.
- Finishing a merge asks nothing. It takes Git's message and every file but those that
  were left out before.
- On a runner nothing is shown first, and a commit holds every file.

A Task Monki delivery commit records those files of the task worktree into Git. It names
the person as `git config` does for that repository, and reaches no Git host. Where
Git has no name or email, a dialog asks for them once, and Task Monki keeps them
for its own commits until Git has its own. The commit is
delivery progress, not follow-up implementation work. If the reviewed diff was
still current immediately before the delivery commit, and the commit holds all of it, the
commit does not make the agent review stale by itself. A commit without a file that the
review read does, and the dialog says so first. The next review leaves out what the
commits leave out.

If a review is running or a follow-up implementation run is active, finish
actions should be disabled with a clear reason.

## PR Status

PR Status is the primary GitHub delivery surface. Task Monki creates or reuses
one draft PR for the Task Monki-owned branch, then records PR identity, check
details, GitHub review rollup, merge state, and whether the PR head is fresh
against the local worktree. Create draft PR shows the title and the description before
they go out: the repository's template, or what the agent said of its work, for the
person to change.

Each refresh also reads what reviewers said on the pull request: review
threads, review summaries, conversation comments and each reviewer's state.
PR Status says who requested changes, who it waits on and how many threads are
unresolved, and Address comments adds the unresolved ones the agent was not
sent to the review request and opens it on the Review tab, where the threads
sit on their lines. People's words reach the agent only when the person sends
them, quoted and attributed. The person answers, resolves or reopens a thread
themselves, from the Review tab or Reply on GitHub; nothing posts on its own.
Whose turn it is decides what is asked of the person: once they wrote the
latest comment, or asked again every reviewer who requested changes, the pull
request waits on its reviewers (Waiting for review), and neither the Now panel,
the board nor the Inbox asks anything of them until a reviewer answers. A
request for changes the person made themselves stays theirs to answer.

Push update is shown only here, and so is Create draft PR once a PR exists.
Before then, Create draft PR sits with the finishing actions when finishing
holds the Overview's Now panel, and in PR Status otherwise, under the same
publish guard. Either way it appears exactly once, and it opens a
small confirmation dialog where the user can edit the default PR title before
creation. The title is request metadata for a new PR only; if Task Monki finds
an existing open PR for the task branch, it reuses the observed PR instead of
renaming it. The action must be disabled with a clear reason when local Git
evidence cannot satisfy the service publish guard, such as no task changes,
missing worktree, unresolved conflicts, branch divergence, or a rejected remote
push caused by newer remote commits. Recoverable publication failures, such as
GitHub authentication or transient network errors, should be shown as the last
failure while leaving the action retryable.

The UI should render one headline from those facts instead of separate
competing badges. Headline priority is:

1. Merged.
2. Closed without merge.
3. Branch diverged or stale.
4. Changes not pushed.
5. PR has newer commits.
6. Checks failed.
7. Checks pending, canceled, or no required checks ran.
8. Changes requested.
9. Waiting for review.
10. Ready to merge.
11. Draft PR.
12. Open PR.
13. Unknown.

Closed without merge is a terminal status for that PR snapshot, but it may
still offer Create draft PR when the task branch remains publishable. Merged PRs
do not offer Create draft PR or Push update.

GitHub checks are normalized into passed, failed, pending, skipped, and
canceled buckets from GitHub's check states. Canceled checks are distinct from
failures, but they still block ready-to-merge status until GitHub reports merge
readiness. Ready to merge requires explicit current PR, check, review, and
merge evidence for the same PR head; absent check or review evidence must not
be treated as success, except that a repository without CI reports no checks
at all, and then the platform's own merge state decides. The PR number is the
link to GitHub; do not add a separate Open PR button when the number can be
rendered as a link.

The detailed PR Status source of truth is
`docs/workflows/PR_STATUS_CARD_FLOW.md`.

## Branches from an answer

**Branch into a new task**, in the menu beside a task's name for its last answer and in the
right-click menu of any finished answer, creates a separate
task with its own worktree and branch. The files are those of that turn, and the
chat goes on with the agent's memory until then (`docs/workflows/CHAT.md`). The
source task records the new task's id, and the new task records its source task and
source run.

If setup fails after the new task is created, it remains visible with its
worktree/setup error recorded. It must not be hidden behind only the source task's
failed action.

After creation, the two tasks are independent execution units. A message, review,
commit, or PR action on one must not mutate the other. The links are traceability
metadata only.
