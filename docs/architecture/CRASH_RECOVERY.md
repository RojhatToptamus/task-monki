# Crash And Restart Recovery

Date: 2026-12-25

This document describes Task Monki's application-level recovery boundary. The
provider-, Preview-, review-, and delivery-specific documents remain
authoritative for their own protocols. Store opening, integrity checks,
quarantine, backup, and restore are defined in `PERSISTENCE_ARCHITECTURE.md`.

## Central Rule

A persisted event saying that an operation started proves only intent. After a
restart, Task Monki observes the system that owns the result before deciding
what happened:

- Git owns worktree registration, local branch, commit, and dirty-tree facts.
- A provider runtime owns its sessions, turns, interactions, and terminal
  results.
- Task Monki's child-process owner proves the lifetime of processes launched by
  the current app instance.
- Preview's authenticated launcher or container labels own live Preview
  resource identity.
- the Git remote owns the published branch ref.
- GitHub and GitLab own issues, pull and merge requests, checks, reviews, and
  merge state.

Recovery may adopt a proven active or completed result, mark an interrupted
operation honestly, or expose an explicit retry or cleanup action. It never
blindly repeats an operation that may already have mutated Git, a provider, a
remote, GitHub, or Preview resources.

## Startup Order

`TaskManagerService` opens and validates the durable store and settles the messages
of every chat (Chats, below). None of this runs a program, so the host is ready from here
on: it answers the reads that the stores alone answer (`fromStores` in the operation
catalogue: the settings, the lists, a task's detail and its files) as they were recorded
last. Every other call waits in its place until the order below ends. So no person's step is
written before recovery, and no program that starts or says its version holds the first
screen. At the end `projection.updated` makes the page read again what recovery changed.

It then reconciles external state in this order:

1. Preview stops resources that carry Task Monki's exact durable ownership
   identity and records the observed result.
2. Current worktrees are checked against the repository's real worktree
   registry. Present worktrees receive fresh local Git observation; unchanged
   observations reuse the latest record instead of appending duplicate evidence.
   An unavailable checkout updates repository and worktree evidence instead of
   leaving a stale `PRESENT` claim.
3. Interrupted branch publication is compared with the exact remote branch ref.
   Interrupted PR creation performs a read-only lookup for the task branch.
4. Enabled provider adapters reconcile persisted servers, sessions, runs, and
   interactions. A refinement or a Preview recipe generation that an earlier
   process left unfinished, and that is `RECOVERY_REQUIRED` once its runtime has
   reconciled, is then recorded lost with a fixed reason and its queue entry
   settled, which would otherwise stay leased after every restart. Its records are
   purged once its session is released: no screen offers to recover one, and its
   provider process is an owned child that ended with that process. One a runtime
   still holds in another state, or whose server runs now, is left to that runtime.
   Connections do not gate recovery: every runtime with unfinished runs starts,
   whatever its connections' states, and each adapter starts the process of each
   connection that has one (its home, or a key it borrows from main for that
   launch). Connections' records are read before any turn. One left `revoked` by
   a stop during Disconnect stays `revoked`, admitting no turn; once the service
   is ready its Disconnect finishes (its key deleted, its turns stopped, its plan
   signed out, its process stopped) before it is `disconnected`. A sign-in in
   progress belongs to its process: it is not recovered, and its connection is
   where it was before. Each runtime's own login is checked once as the app
   starts (the first page counts as the page opening), so a computer with none
   says so; nothing polls.
5. The read-only copies that side chats and the Preview's chat read are removed:
   write permission is restored, the worktree registration is removed from the
   repository, and Git prunes only when a registration survives. Shutdown runs
   the same sweep. The next message makes a new copy.
6. Normal post-run and workflow evidence repair continues through the existing
   service paths. Every completed current implementation turn whose Git
   outcome was not recorded, its task still In Progress, gets
   its post-run snapshot (again, if it is missing) and its outcome.

Failures are isolated to the affected task or runtime. One unavailable
repository, remote, provider, or GitHub account does not permit Task Monki to
mutate a different task's resources.

The deterministic development seed host deliberately skips external recovery.
Its worktrees, runs, and provider records are synthetic UI scenarios, and the
host disables provider startup for the same reason. Normal desktop and
non-seeded development startup always run reconciliation.

## Worktrees And Local Git

An interrupted `CREATING` record is not assumed to mean either success or
failure. Startup asks Git for registered worktrees and records `PRESENT`,
`MISSING`, or the verified error. For a present worktree, the normal Git
snapshot adopts a commit or dirty state that completed before the crash even if
Task Monki never saved the completion event.

A missing worktree is not recreated during startup. Explicit restoration keeps
the same worktree record, branch, iteration, and recorded base. It recreates the
last verified commit, or the base when no later commit was recorded. An existing
branch at another commit blocks recreation. Restoration never transfers dirty
files or silently changes the base. The next message of the task's chat restores a
missing worktree in the same way before its turn starts.

### After A Power Cut

A power cut or a reset leaves files that were written in the last half minute with their names and without
their content. Git flushes few of its own: its link in the worktree (`.git`), the branch, the index, the objects of
a commit and all files of a checkout can be empty at once.

What Task Monki makes is on the disk before the task goes on (`flushWorktree`): a new or repaired worktree with
its branch and its checkout, and the folder after a commit or a merge of Task Monki's. On Linux that is one
`sync -f`, on macOS each file. It takes about 0.1 s for 2,300 files, and work goes on after 10 seconds at the latest.
Windows has no such step. The commands that write a commit or a reference run with `core.fsync` for
`loose-object,reference` on every system. Git before 2.36 does not know it. No value of it reaches the `.git` file.

Verification tells a folder that is gone from one that is there and lost what makes it a worktree: a missing or
empty link, registration, index or branch, or a commit without content. It records the second as `MISSING` with
`damaged`, and changes nothing. Explicit restoration and the next message of the task's chat repair it
(`repairWorktree`):

- The commit is the branch's, if Git can read it with all that it added. Such a branch never moves back. Otherwise it is the newest
  whole commit that the branch's log, or the worktree's own, names after the recorded one, and otherwise the
  recorded one.
- An empty branch file and the lock of the branch are removed first, because Git refuses every step on them.
  Nobody works on the task's own branch while its folder is gone or damaged. The same holds where the cut came
  before the folder, and the worktree is made anew. The locks of the registration go for that reason too.
- Empty objects are removed: Git takes one for the object that it names, and would build the next commit on it.
- The link and the three files of the registration are written where they are empty. An index that is empty or names lost
  objects is built from the commit. Without an index, Git never ended the making of the worktree, and its
  lock (`locked`) goes too.
- Every file of the folder with content stays, tracked or not. A tracked file that is empty there and not in the
  commit comes back, and with a lost index also one that is not there.

The folder is the agent's to write, so the check and the repair follow no link in it and wait at no pipe. A file is
written new after what stood at its place is gone. A tracked file does not come back where its folder is a link or
a file by now.

A branch that is checked out in another folder, and a repository of its own in the folder, refuse the repair. A
Design keeps its own recovery and is not repaired. What an agent wrote in the last seconds and no commit holds is lost.

A setup of a new worktree (`WorktreeRecord.setup`) that ran as the app went is not run again
by itself. Startup records it as failed, and the held message waits for the person's word.

A folder that the person removed (**Remove worktree**) leaves the same record as a missing
one, and its history says that the person removed it. An interruption before Git removed the folder
leaves it present. After that, the next start finds it missing. In both cases nothing but the
folder is affected.

Existing Design worktrees use ordinary verification before Git evidence refresh.
Repository Designs keep an accepted Git snapshot reference separately from the
latest observation. Refresh and restart do not advance that reference. Owned
setup, turn completion, recovery, and explicit acceptance can advance it.

Interrupted initial Design creation can complete during startup. A previously
available repository Design worktree requires explicit Recover workspace if
missing. Recovery uses the accepted commit and refuses a changed branch.
Standalone Design retains its managed-source reconstruction behavior.

Candidate publication uses a recorded commit or branch checkpoint. It does not
scan Git's object database for orphan commits. Index repair holds Git's index
lock and refuses unexpected staging. A dead verification generation prevents
Ready publication even when source publication can be repaired. Archived
Designs remain stopped; their managed data survives cleanup and reconciliation.

External checkout verification never creates directories, changes permissions,
switches branches, or removes checkout files. A moved external checkout requires
explicit reconnection to a registered path in the same repository and branch.
Historical run and evidence paths stay unchanged. A later coding turn starts a
fresh session when the recorded session still belongs to the old path.
Task deletion stops only Task Monki-owned resources and cannot remove an external checkout.

## Chats

Nothing goes out by itself after a restart. `ChatService.recover` settles each message
by the stored run before any provider starts:

- A message that waited is held, and its chat's pause says that the app closed.
- A message whose turn was starting was read if the provider's turn is known. If that
  run ended without one, it is not known whether the agent got the message. If the run
  was not recorded or was still starting, the message waits again, held.
- A message that joined a turn was read if that turn completed; otherwise that is not
  known.

The chat of a bot is the exception. An answer of a bot does nothing that the person did not ask for, so words that no
agent has go out once the host recovered (`BotService.start`). What the app wrote to wake the bot is dropped, and comes
again from the records.

A task that a bot leads goes on by itself too, because nobody else would let it: `BotAutopilot` sends **Continue** once
after a turn that the end of the app cut, and lets out what the bot wrote and the start held. Neither happens where the
person's own words opened the turn or wait, or where the app ended without a quit during the last two turns of the task:
one of them may be the reason, and then each start would begin it again. The person is asked instead
(`docs/workflows/BOT_WATCH.md`).

The record of an agent's program tells the two kinds of end apart. A quit writes `STOPPING` before it ends the
program and `EXITED` after that. A crash, a killed process or a power cut leaves the record open, and the next start
(`reconcilePersistedServerOwnership`) marks it `LOST` with `APP_CRASHED_REASON`.

The message that each of these steps sends has an id made from what it answers, so a step that is done again after a
crash sends nothing twice. A wake is settled by the stored end of its turn (`BotWatch.settleWake`). If the app was
away for more than ten minutes while an agent of the bot worked, the bot hears once from when to when
(`Bot.aliveAt`).

A message whose delivery is not known is never sent again by itself: the person sends it
again. **Resume** sends what is held, also before Git has looked at the turn that the start ended.

A turn that ran when its agent's program ended is over once no program can find it
again. The adapter emits `TURN_LOST_EVENT`, and `AgentOrchestrator` ends the run as
failed with the reason that the adapter recorded: the agent stopped, or the app closed.

- An ACP turn is lost with its process, and at the next start of the app.
- A turn that was recorded and never began is still `QUEUED`, which is only so before the first word goes to the
  agent. No program knows it. Once every runtime reconciled its own, the next start ends it like a lost one, and
  its message waits, held. A review or a refinement that never began ends as interrupted.
- For Codex, the next App Server resumes the thread first. It adopts a turn that still
  runs and finalizes one that ended. Every other turn is lost.
- A turn that no program looked for again stays `RECOVERY_REQUIRED`, and its chat
  starts nothing, until the person presses Stop or the app starts again.

`docs/workflows/CHAT.md` describes what the person sees.

## Bots

The rights of a bot are compared with the clock of the computer and never with a timer alone. `BotService.start` runs
after the host recovered, and `BotPermissions` starts first:

- A permission that passed its end is over. So is one of an app that was away for more than ten minutes: while one is
  given, the app writes `Bot.aliveAt` once a minute, and every reading of the right compares it. A sleep of the
  computer and a restored profile end it in the same way. A restart of the host after a fault takes seconds and does not.
- A turn of a led task that ran under a right to approve is named in its lead (`BotLead.borrowed`). As it is over, what
  was refused in it becomes rows of the bot's log in the same write that forgets the loan, so a crash neither loses
  nor doubles a row. A turn that still runs and whose right ended goes on with the access of its task.
- An answer to an agent's request is sent once, as every answer: a request whose answer is not known is `STALE`.
- `BotDelivery` keeps nothing between two steps. It reads Git, the records and the Git host anew before each one, so a
  commit, a push, a pull request or a merge whose answer was lost shows there and is not done again. A list of merges
  that the person pressed for ends with the app: the rest waits for their next press.

## Provider Runs And Interactions

Persisted ownership remains recoverable for `QUEUED`, `STARTING`, `RUNNING`,
`AWAITING_APPROVAL`, `AWAITING_USER_INPUT`, `INTERRUPTING`, and
`RECOVERY_REQUIRED` runs, including when an earlier server record is already
terminal. A chat's turn that cannot be found again ends as failed, and a transient
one is ended at startup (step 4). Each adapter reconciles
the provider it owns and applies its existing no-resend rules. A prompt,
approval, answer, interrupt, review request, or other ambiguous mutation is
never replayed automatically. A request the person can
answer commits with the task's record of its wait, so a crash cannot leave
one without the other.

A turn whose connection Task Monki signs in is missing, expired or refused is
refused before its run exists, and one its provider refuses for the connection's
sign-in or key is `FAILED` as not delivered, in the connection's fixed words;
either holds the chat's waiting messages and is never retried on another
connection. Disconnect closes the connection's admission at once and deletes a
key connection's key, stops every turn on it as its owner's Stop does (a
task's as the task's Stop, a refinement's by its cancel, a Preview
recipe turn by its runtime turn's interruption; one admitted but not yet
recorded once it is), asks a turn still running again, stays `revoked` until
they have ended, then signs out and stops the connection's process, asking
again while it refuses. A Disconnect that fails stays `revoked` with its reason,
and Disconnect again finishes it. An account reading that lands after a
Disconnect began is dropped. Shutdown ends a sign-in in progress with its
process.

Terminal reconciliation preserves the recorded run completion time. The time
of event receipt does not replace that historical value, and later updates to a
settled run, such as its post-run Git snapshot, keep it. Startup identifies a
review outcome by its run: when the Task
store already records that outcome, under whichever operation recorded it,
startup only settles the runtime record and does not publish the result or
capture post-run evidence again. A review outcome projected again keeps the
walkthrough artifact its run already holds instead of writing a second.

Graceful runtime shutdown first removes adapter event producers. It then drains
events that Task Monki already accepted before it stops the adapters. Store
shutdown cannot race a previously accepted provider terminal event.

Long-lived provider processes, external-tool and provider probes, mutating or
remote-inspection Git commands, GitHub commands, and Docker/Compose CLI
children run through a small owner process. Local read-only Git inspection
remains a bounded direct command so routine evidence refresh does not create a
second process per query. If the app process disappears, IPC ownership closes
and the owner stops only its exact target process group. Normal cancellation
and shutdown still use the existing joined supervisor paths. Persisted PIDs
from an earlier app instance are evidence only; Task Monki does not kill an
unrelated process that later reused a PID.

## Preview

Preview keeps its existing stop-only startup reconciliation. Native launchers
must authenticate with the durable instance token, and managed containers must
match the complete Task Monki ownership labels. Startup never adopts an
unverified listener or container and never deletes a merely similar resource.
Docker and Compose CLI children share the application owner-death boundary;
daemon-side resources remain governed by exact labels and stop-only
reconciliation.

A look of a bot leaves nothing that a restart goes on with. Its preview is an ordinary one and ends with the
preview host. Its browser leaves a marker, by which the next start closes it and removes its folder, as for a
Design. A look that did not end has stored no picture.

## Git And GitHub Delivery

Commit recovery reads local Git; it does not run another commit automatically.

Before pushing, Task Monki durably records `PUSHING` with the exact local HEAD,
remote, and branch. After a crash or an uncertain push result it reads the exact
remote ref:

- the attempted SHA is present: record `PUSHED`;
- the ref is absent: record `FAILED` and allow an explicit safe retry;
- the ref differs, the attempted SHA is unknown, or the remote cannot be read:
  record `AMBIGUOUS` and block mutation.

Startup and the next explicit delivery action re-read an ambiguous exact remote
ref before local auto-commit or GitHub preflight. This guard applies to both
Publish branch and Create draft PR. The explicit action pushes only after that
observation proves the ref is absent; it adopts the attempted SHA when already
present and otherwise remains blocked without mutating local Git or the remote.
An unchanged ambiguous observation reuses its existing record.

Startup reads the remote ref and searches the Git host with a token that
Electron main lends from the person's link. Without a link the read finds no
credential and the record stays `AMBIGUOUS` (or the search records its failure)
until the next explicit action.

Before creating a pull request, Task Monki records the request. Startup only
searches for an existing open PR on the task branch. It adopts a match and
never invokes PR creation. The normal explicit creation path also searches
before creating. A failed recovery lookup records `GITHUB_SYNC_FAILED` so the
task exposes the failed observation and retains an explicit retry path.

A push to an opened pull request's own branch records the branch and the head
Task Monki last observed for it, and is leased on that head. Finding the branch
still at that head proves the push did not land: the record becomes FAILED and
a retry is safe. A lease the remote refuses is FAILED as well, with nothing
changed. A different unexpected head stays AMBIGUOUS. Sync branch refuses while
that push is unresolved, and never moves off a commit the task pushed.

Opening a pull request fetches objects only, then records the task, iteration
and worktree in one transaction before the checkout. An interrupted checkout
leaves a CREATING or failed worktree that Recover recreates at the recorded
head, fetching it again when the objects are gone; a head the platform no
longer has requires opening the pull request in a new task. Sync branch first
records a base both the old and the new head descend from when the pull
request was rewritten, so an interruption leaves a worktree that verifies.

Marking a pull request ready, merging it, replying on it, resolving or
reopening its threads, asking a reviewer again and running its failed checks
again are the person's explicit writes, and nothing repeats them. Before a merge Task Monki records
`PR_MERGE_REQUESTED` with the head and the method; the merge itself is pinned
to that head (`sha`), so a retry can never merge a different commit, and after
a crash the next refresh reads whether the platform merged. Marking ready is
idempotent on the platform. Replies post one at a time and are recorded as
`PR_REPLIES_POSTED` once they land, naming the discussions answered; a thread's
reply also shows in the thread itself, so after a crash Reply offers only the
discussions the person has not answered since the agent did. A review's answer
is a comment of its own, so a crash after it lands and before the record is
written leaves Reply offering it once more; the comment is on the platform to
see. Resolving or reopening a thread, and asking a reviewer again, are
idempotent on the platform; each is recorded once it lands, and after a crash
the next reading shows the thread's or the reviewer's state. Running failed
checks again is recorded as `PR_CHECKS_RERUN_REQUESTED` after the platform
accepts it, and nothing repeats it: a crash before the record leaves the runs
started, which the next reading shows as pending checks. Merging observes the
worktree before the write, so a crash cannot leave local work behind a merge
Task Monki made. Refresh of a task opened from a pull request reads the
worktree before it records the platform's reading, so a merge made on the
platform completes the task only when the worktree holds nothing the pull
request lacks.

A branch update (Pull changes or Update with <base>) fetches objects only, then
records `BRANCH_UPDATE_REQUESTED` before Task Monki's own `git merge` in the
worktree; Pull changes also records the base branch's tip it read. Git owns
the result, and nothing repeats the merge: a merge Git stopped on stays in
progress until Push update commits it. The merged base becomes the task's base
once the branch holds it, moving forward to where the branch meets the recorded
tip; after an interruption, the next Push update adopts it.

GitHub refresh is read-only and has no durable in-progress state. If it is
interrupted, the last complete snapshot remains current until the user retries
Refresh; startup does not manufacture or repeat a refresh.

## The Host Process

On the desktop, the profile, `TaskManagerService` and every owned child belong
to This computer's host, an Electron utility process
(`src/host/desktop/main.ts`). Electron main holds no database and runs no provider; its
`HostSupervisor` starts the host, hands each renderer load a MessagePort, and
decides what happens when the host ends:

- A host that cannot open its profile, or whose recovery fails, is classified and never restarted:
  `PROFILE_LOCKED` (another live owner holds the profile lease),
  `PROFILE_OLDER_VERSION` or `PROFILE_OTHER_VERSION` (an older or another version of
  the app wrote the database), `PROFILE_CORRUPT`, `PROFILE_NO_ROOM` (the disk is too full to
  update the database), or
  `STARTUP`. The host reports the class, and its exit code (64 to 69) carries
  it when the message is lost. Only This computer's parts show it,
  under their own heads: the state's title, the last 4 KB of the host's
  output behind Details, and the one step that helps: Restart, Start fresh for data
  of an older version, Check for updates for data of another version, or Show data
  folder when the data cannot be read, which main reveals in the system's file
  browser. Quitting is the system's.
- **Start fresh** starts the host once with `setAsideOlderData`. The host moves the
  `storage` folder aside whole and opens a new one
  (`PERSISTENCE_ARCHITECTURE.md`, Schema). No other start moves data.
- A host that ends while ready, during recovery too, is restarted after 1, 5 and 15 seconds. A
  fourth crash within five minutes stops it, shown as above. The new host runs
  the startup order above; no call is replayed. A call in flight when the host
  died fails with `HOST_OFFLINE`. The page takes only the port it asked for
  while that host is current, and reads everything again when the new port is
  welcomed, as it does after a launch whose calls failed.
- The Design canvas hides while no host is ready. Its routes and their
  network leases belonged to the host that stopped; none is released on the
  next host. Once a host is ready, the canvas the page still asks for is
  resolved and shown from it afresh. A cutover never waits on the canvas: the
  host switches its route and the canvas reloads the new revision.
- The host polls its parent every second and shuts down when main is gone; on
  macOS the utility process also dies with main. A later launch reclaims the
  dead process's profile lease.
- The computer stays awake while a turn works, and while a bot's work can go on by a permission that the person gave
  until a time (`KeepAwake.keepFor`), unless the person turned that off. The
  host decides it from the committed status of its runs (`KeepAwake`), from the end of
  recovery on: a turn that waits for the person or for recovery does not count, nor does
  the record of an agent's own helper. The host tells main, and main alone holds the
  system's lock (`SleepBlocker`). Main lets go when the host says so, when the host ends
  in any way, and as the shutdown of the host begins. The screen can turn off, and closing
  the lid can still put a laptop to sleep.
- Quit reads `autoInstallUpdatesOnQuit` through main's client, waiting at most
  5 seconds; if the host cannot answer, a downloaded update waits for a later
  quit. Main then asks the host to
  stop: it refuses new calls with `HOST_STOPPING`, closes the Design canvas
  routes main holds, shuts the service down and closes persistence. Main kills
  the host if it has not exited within 60 seconds.

Before the host is ready it serves no caller, and during recovery main's own operations
wait as a person's do: nothing in startup recovery calls back into main. Owned children of a host
that died are stopped by their launchers, and previews by the supervisor's
parent-death handling, as for a crashed app before.

The same host runs on a person's own server, where a relay starts it and no main process
watches it (`OWN_SERVER.md`).

## Shutdown And Limits

Graceful shutdown stops admission first, then joins provider, Preview, local
host, and store owners. The owner process covers abrupt app death for newly
launched children. It cannot retroactively prove ownership of arbitrary legacy
processes, and Task Monki therefore does not kill them by PID.

A shutdown stops the downloads of agents and Design's browser. After a crash or
a quit, a partial file stays and the next download goes on from it. No program
starts from a folder that was not unpacked whole.

POSIX process groups provide the tested descendant boundary. Windows uses
`taskkill` for the exact owned tree, but the platform limitation documented in
the runtime architecture still applies when a leader has already escaped
before Task Monki can observe it.
