# Persistence Architecture

Date: 2026-12-25

This document describes Task Monki's current local persistence boundary. It is
the source of truth for storage ownership, transactions, the schema,
backups, restore, and corruption handling. Product-specific recovery after the
store opens remains documented in `CRASH_RECOVERY.md`.

## Ownership

`ApplicationPersistence` opens one profile and composes every durable store
over one `AppDatabase` connection and one `ManagedFileStore`. A profile-level
lease prevents two application or recovery owners from mutating the same
profile.

The process that holds the lease is the host (`createHost`): This computer's
utility process on the desktop, and the dev host in development. Electron main never opens the profile. A host refused
because another live process holds the lease fails as `PROFILE_LOCKED` and is
not restarted; the lease of a host that died is reclaimed by the next one.

The lease names its process by its number and by when that process started
(`src/core/process/processStart.ts`), because after a crash or a restart of the machine
another program can have the number. An owner is gone when no process has its number, or when
the process that has it started at another time. Where one of the two starts is not known, as
in a lease of 0.7.0 and on Windows, the number alone decides, and a number in use keeps the lease. A lease
that cannot be read is never taken. Of several starters, one clears the lease of a dead owner:
the one that links the claim with that owner's token as its name. If it ends before it is done,
the next starter follows it with a claim of the same kind. So a claim that stays behind keeps
nobody out, and the next owner removes it.

| Data | Authoritative owner | Physical representation |
| --- | --- | --- |
| Tasks, boards, repositories, workflow, worktree records, local evidence, Design metadata, chats with their messages and unsent words | Task Monki domain stores | Normalized SQLite tables |
| Provider servers, sessions, runs, items, interactions, queues, usage, telemetry, operation receipts, and recovery records | The Task Monki runtime store owns its records. Providers remain authoritative for external runtime state. | Normalized SQLite tables |
| Application settings | Task Monki settings store | One revisioned SQLite record |
| Attachment and artifact bytes | SQLite owns identity, reachability, size, digest, and media metadata. `ManagedFileStore` owns byte publication and verification. | Immutable files below `storage/files` |
| Application previews and secrets | Previewhost owns runtime records, retained data, and encrypted secret storage. | Profile-local `preview-runtime` directory, outside Task Monki's SQLite backup |
| Managed Design source | The managed Git repository owns commits, trees, and refs. SQLite owns Task Monki's repository and Design records. | Git repositories below `storage/design-repositories` |
| Code each review read, and the files before and after each turn | A private bare Git repository per source repository owns the trees and the refs that keep them. The review gate, the run (`changes`) and an older version of a chat record each tree's id. | Profile-local `review-snapshots` directory, outside Task Monki's SQLite backup |
| Redacted provider protocol diagnostics | The runtime server record owns retention. The journal owns bounded byte segments. | NDJSON below `storage/protocol-journals` |
| User repositories, ordinary task worktrees, Git remotes, GitHub, provider processes, and Preview runtime objects | Their external systems | Task Monki observes and reconciles them. It does not copy them into application persistence. |

Many SQLite records retain a complete JSON payload and typed columns for
relationships and indexes. For these tables, the payload is the logical record.
The columns are constrained projections. The Task and runtime mappers verify
their indexed columns and joins against each payload. A disagreement stops the
load.
Runtime records are not duplicated into Task-owned tables. `SqliteTaskStore`
joins the runtime projection for existing callers without persisting
that projection.

Runtime events are a bounded recent diagnostic stream, not the durable owner of
operation idempotency. They are in SQLite alone: no state in memory holds them. Each
event has a number that only grows. The transaction that appends one removes every
event that is 200,000 numbers or more behind it. `operation_receipts` owns replay and conflict
detection independently of that retention window. Task- and
prompt-refinement-owned receipts remain until their owner is purged. The two
application-wide streams (shutdown state and ownerless telemetry) each use an
independent bounded receipt window.

The renderer is not an application-data store. Its `localStorage` holds only what the
page can lose: layout (`task-monki.workspace-layout.v1`), what New task, New chat and
Review last showed or chose, the words of a new chat before its first message, and a
copy of the person's preferences. Tasks, chats, settings, workflow, runtime,
Preview, artifacts, and attachments remain host data.

### Bots

`BotStore` alone writes the tables of the bots: each bot with its notes, rules, goals, led
tasks, permissions, questions, promises, log and told words (`src/shared/bot.ts`). Tasks, chats and
evidence keep their owners. A record is checked on its way in and out, with its columns. One
that cannot be read turns its bot off, gives no right, and keeps nobody from the rest. The
database itself holds four rules: one main bot, one lead for each task, one given permission for
each bot, and none without an end.

A bot's chat is a task of kind `TALK` with `Task.botId`, which nothing archives, deletes or
makes a task. A bot and its chat are made in one transaction, the main one at the first start of This
computer's host (`addBot`). They are deleted in one transaction too, with all that is the bot's own; the tasks that it led and the
notes stay. The main bot can only be turned off. `bot_refs` holds the short ids that stand for real ones in text for a model. No
row of it changes while the bot exists, so a number never means something else later. It knows
when it was given, because a number in words from before that was invented by the model.
A turn has one row in `bot_log`, which its steps change while it runs.

The pictures of a page that a bot saw are artifacts of the task (`page-picture`), named by its lead
(`BotLead.looks`). Both change in one transaction. The newest three pages of a task stay, and all go seven days
after the lead ended, or with the task.

`BotLead.seen` holds the facts that the bot was told last, and nothing else copies a task's state. `Bot.wake` is stored
before the wake goes out, with the facts that it tells. They move to `seen` in one transaction with its removal, once its
turn ended well. `Bot.news` holds the few things that no comparison finds again, such as the end of a lead.

The change of a led task has an id, `GitSnapshotRecord.changeId`: Git's own id of its lines, computed for the tree that the snapshot
names. A review keeps the one that it read (`AgentReviewGateProjection.reviewedChangeId`). A Git before 2.39 cannot say it,
and the tree of the files stands in its place.

At a start, `foldOldTurns` takes the sessions of a bot's chat that ended more than 14 days
ago, are not among the newest 40, and that nothing goes on from. Their answers move to `bot_said`,
and the sessions go with all records of their turns, each in one transaction. The person's messages stay.

### Chats

`chats` has one row per chat that stored something about itself: its task, kind, the
person's choice of agent and model, the session it goes on in, its pause, its unsent
words and staged files, its older versions and its conflicts. A main chat has its
task's id. `chat_messages` has one row per message: its chat, order, state and the run
that carries it. Neither copies turn status or provider messages. `CHAT.md`
(`docs/workflows/`) describes what the fields mean.

A message's id is made by its sender's side, and a repeated send with the same id
returns the stored message. `updateChat` changes a chat and its messages in one
transaction, together with the files of a message and the draft that it empties. A
message reserves its run's id before the run exists, so after a crash that id tells
whether a turn was admitted (`CRASH_RECOVERY.md`).

A chat holds at most 50 waiting messages. A message or a draft has at most 200,000
characters, and a message at most 20 references. No provider or Git operation runs
inside such a transaction.

## Profile Layout

The desktop app keeps all of its data in one folder of its own, `task-monki Data`
in the system's folder for application data. Electron main sets it before anything
reads it, so the database, settings, managed files, keys and links share it.
`--user-data-dir` names another folder. Versions up to 0.5.0 keep their data in
the folder `task-monki`. This app neither reads nor changes that folder.

For a profile root, current application-owned paths are:

```text
<profile>/
  .task-monki-storage.owner.lock
  storage/
    task-monki.sqlite3
    files/
    protocol-journals/
    design-repositories/
    design-worktrees/
  storage.older-<timestamp>-<id>/
  backups/
    backup-<timestamp>-<id>/
    before-<number>-<time>.sqlite3
  no-project/
  bot/codex/<connectionId>/
  review-snapshots/
  connections/
    <connectionId>/
  connection-keys.json
  servers.json
  programs/
    <name>/<version>/
    .partial/
```

`design-worktrees` are derived data.
Managed Design repositories are durable. Registered-repository Design commits
remain in the registered Git repository; profile backups do not include that
external repository or uncommitted worktree edits. The host keeps ordinary task
worktrees outside this persistence root, in `~/.task-monki/worktrees`
(`taskWorktreeRoot`), a folder that no system cleanup empties. Preview runtime
data is also outside this root.

`review-snapshots` holds the trees of reviews and of turns. Backups leave it out.
`no-project` is the empty folder of the chats without a project. It is always the same and is
made again where it is gone, so backups leave it out too.
A Git snapshot records the id of its files' tree (`treeSha`) to compare by content: a
commit of the same files is no change (`sameFiles`). Files left out of the commits
(`leftOut`, an optional field) are not in it. `wholeTreeSha` is the tree with them, and
`sameFiles` compares that one where two readings leave out different files. No ref keeps that tree, and nothing
reads it back.
Without a tree, a review compares the changed files instead of the exact code, a turn
shows no diff, and the files of that time cannot be put back.

`bot/codex/<connectionId>/` is the home in which Codex speaks for the bots, with a link to the sign-in and no copy
of it. A bot's own records hold what it knows, so everything there can go, and backups leave it out.

`connections/<connectionId>/` is each connection's own home, mode
0700: the runtime's `CODEX_HOME` or `CLAUDE_CONFIG_DIR`, which holds a plan's
sign-in and the connection's sessions, and never a key. The runtime owns it;
Task Monki creates it, keeps it on Disconnect, and removes it on Forget.
Profile backups leave it out, as they leave out everything outside `storage`.
`connection-keys.json` (0600) is Electron main's: each key connection's key as
`safeStorage` ciphertext with its last four characters. The host borrows a key for one launch and never stores it.
The file is not application persistence, and a restore does not touch it.
`servers.json` is main's too: the names of the person's servers and the one that shows (`OWN_SERVER.md`).

`programs/` holds the downloaded agents and Design's browser, and `.partial` the
downloads under way (`ProgramDownloads`). Everything in it can be downloaded
again, so backups leave it out. At each start, the app removes half-unpacked
folders and versions that it no longer lists.

During restore, the staging or live root can contain
`.task-monki-restore-intent.json`. This temporary marker remains until restore
activation or explicit recovery completes.

## Writes And Concurrency

`AppDatabase` owns one SQLite connection. It serializes reads, writes, backup
snapshots, and shutdown through one admission queue. A top-level mutation uses
`BEGIN IMMEDIATE`. Nested store calls on the same database join that transaction.
Synchronous commit and rollback callbacks only publish in-memory state after
SQLite decides the transaction. Deferred callbacks perform ordered file cleanup
after the database queue is released. The originating mutation still waits for
that cleanup. A write cannot span two application databases.

The connection enforces foreign keys, disables extension loading and trusted
schema use, and uses `journal_mode=DELETE` with `synchronous=EXTRA`. This is a
single-process desktop design, not a multi-process database service. External
I/O must finish before a database transaction begins. A store must not keep a
transaction open while it waits for a provider, Git, GitHub, Docker, or another
external system.

### Records In Memory

The Task store and the runtime store keep their records in memory, as the database
holds them. A stored record is frozen and never changes: a write puts another record in
its place. These rules follow from that, and keep the work of a write independent of the
history:

- A write works on new lists with the same record objects (`draftOf`). It finds what it
  changed by comparing the objects (`listChange`), and saves those records alone. A
  record that says the same as before gives its place back to the stored one.
- Memory changes only after the transaction commits. A rollback leaves the earlier lists.
- `snapshot()` gives a reader lists of its own with the stored records. A reader that
  changes a record gets a `TypeError`.
- What tasks see of a runtime record is made once and kept with that record object. A
  list whose records did not change stays the same list, so the Task store sees by the
  object that it has nothing to do.

A start checks all records. A write of the runtime store checks the records that it
changed, with those that they refer to. Where it removes a record, or moves one to
another owner, session or run, it checks the whole state (`movesReferences`). The unique
indexes refuse a second record with the same key in the same transaction.

The Task store checks that the records of tasks and agents belong together when it reads
the runtime's records. It runs the rules on a small state of its own: the changed
records, all that they refer to, any other record with the same unique key, and the whole
Design where one is concerned (`changedPart`). If that part does not hold together, the
whole state decides. A new rule that depends on a record's place needs that field in
`PLACE_FIELDS`, and a new reference its field in `REFERENCE_FIELDS`. A missing reference
only costs time, because the whole state is checked then.

Managed bytes are published before the referencing transaction. Publication
uses a private, exclusive temporary file. The store flushes the file and
atomically renames it. It synchronizes the directory where the platform
supports this operation. It then verifies the byte count and SHA-256.

An existing immutable path is accepted only when its bytes match. A transaction
rollback removes newly published, unreferenced bytes. The store removes old
bytes only after the reference deletion commits. A failed deletion remains in
`managed_file_gc` for the next startup. Managed-file reads and retirement
deletions share an admission queue, so a read that selected the old revision
finishes before post-commit cleanup can unlink it. A deletion barrier keeps
referenced bytes stable during a backup.

Shutdown first drains backup work and accepted store operations. It then drains
the database admission queue and `ManagedFileStore` cleanup before closing
SQLite and releasing the profile lease.

## Startup And Recovery

Opening a profile performs these persistence checks before normal product
reconciliation:

1. `ApplicationPersistence` verifies private profile ownership. Then it
   acquires the profile lease.
2. It rejects an interrupted restore before it initializes any managed-file
   path. It also rejects an empty database or a missing database with durable
   storage residue.
3. `ManagedFileStore` initializes its root. It removes stale publication
   temporary files.
4. `AppDatabase` opens SQLite. It verifies the application id and schema
   version, takes the steps from an earlier one, or creates the schema in a new file. Then it runs SQLite integrity checks.
5. The runtime store loads and verifies its records. It reads its log of
   events in pages, checks each one and their order, and keeps none. It retries
   garbage collection and reconciles retained protocol journals. The settings
   store initializes.
6. The service loads and verifies Design drafts. It registers retained
   attachment drafts. Then the Task store loads and verifies its
   records. It retries garbage collection and removes the files that no record names.
7. The service uses the recovery order in `CRASH_RECOVERY.md`. Previewhost
   reconciles its own runtime records and validates secret storage independently.

A missing database is valid only for a new profile or an empty first-start
directory skeleton. Startup preserves all suspicious residue and fails closed.
It never turns interrupted restore state into a new empty profile.

The database is the profile. If its integrity, identity, schema, or relationships fail,
startup stops. One file beside it never keeps a person from the rest of their work:

- Startup checks no managed file. The code that uses a file checks its size and SHA-256
  first, follows no link, and refuses a file that is missing or changed.
- Such a file is a fault of the one message, turn, or Design that needs it, which says so.
- If only the rights of a file changed and its content is right, its rights are set again.
- The clean-up removes plain files that no record names. It leaves everything else, such as
  a link or the `.DS_Store` of Finder, and a file that it cannot remove is no fault.

Task Monki does not
silently repair payloads, adopt unreferenced files, or reinterpret an
unidentified database. External mutations can have succeeded before a stop.
Task Monki observes them through their owning systems. It never replays an
interrupted local record.

`ApplicationPersistenceRecovery` is the offline recovery owner. Restore and
quarantine acquire the same profile lease used by the live application, so all
live database handles must be closed. Quarantine atomically renames the complete
live `storage` directory and performs no automatic salvage or replacement.
Restore and quarantine of damaged data have no end-user interface. Startup does not
restore, quarantine or set data aside automatically.

## Schema

Diagnostic messages can contain whitespace and line breaks from command output.
Validation checks their string type. Identifier validation remains strict.

Tasks and Designs keep their creation-time agent profile in their task payloads.
It needs no table or column of its own.

Task payloads carry `Task.remoteSource` and the `remote-source`
artifact kind: the captured issue or pull request text as immutable JSON (title,
body, labels, ten most recent comments, each bounded), owned by the task and
deleted with it. One task holds each issue or pull request: opening one again
returns its task, and startup refuses two tasks with the same provider, host,
lowercased repository path, kind and number. A pull request source also records
the opened head, merge base and branches. A push to an
opened pull request's branch records `previousRemoteSha`, the head its lease
names. Platform text is stored trimmed, and HTML comments outside code, which
the platforms hide from readers, are left out of captured text. A task source, pull request,
check, review or merge observation is validated as it is written, so a value the
store could not load fails that action instead of startup. They also
carry pull request feedback: each review observation may keep a `feedback`
summary (artifact id, digest, unresolved and discussion counts, reviewers with
an optional `bot` mark, the reading account as `viewer`, and the platform times
of the person's latest comment and anyone else's, `lastViewerCommentAt` and
`lastOtherCommentAt`) whose
`pull-request-feedback` artifact belongs to the same task and holds the bounded
threads, reviews and comments; unchanged feedback reuses its artifact, and a
failed read keeps the last one. Startup refuses a summary whose artifact is
missing or another task's. A review request may hold `DISCUSSION` items and a
review draft `includedDiscussionIds`. Task events record the person's writes to a pull request:
`PR_MERGE_REQUESTED` (number, head, method, whether the branch is deleted)
before a merge, `PR_REPLIES_POSTED` (number, counts posted, resolved and
reopened, reviewers asked again, and the ids of the discussions answered) after
replies, a resolve or a reopen land, and `PR_CHECKS_RERUN_REQUESTED` after the
platform accepts running failed checks again. `BRANCH_UPDATE_REQUESTED`
(`from`, `ref` and `sha`, with the base branch's tip as `baseRef` and `baseSha`
for Pull changes when it was read) is recorded before Task Monki merges a pull
request's newer commits or its moved base into the worktree. The person's
Git host links are not in the database: Electron main keeps a pasted token in a
file of its own beside connections' keys (`github-link.json`, `gitlab-link.json`,
0600), its secret as `safeStorage` ciphertext.

Task payloads keep the walkthrough each review writes with its
findings: the review gate's `walkthrough` is `STORED` (the review run and its
artifact) or `UNAVAILABLE` with a reason. The `review-walkthrough` artifact
belongs to the review run and holds the walkthrough as Task Monki checked it
against the change the review read and the findings it wrote; one larger than 2
MiB is refused before anything is written, and a run keeps one, so an outcome
projected again after a restart reuses it. A new review keeps a stored
walkthrough on its gate as earlier context until its own outcome replaces it.
Startup refuses a stored walkthrough whose run is not a review of the task or
whose artifact is another run's. Task payloads also record the person's
decisions on the agent's answers to a request: `REVIEW_REQUEST_ITEM_DECIDED`
carries one (`ACCEPT` or `REOPEN`, the review, the message that carried the
request and the item's number), and the review gate keeps them in order as
`requestItemDecisions`, at most 200 per review, cleared when a new review starts.
`REVIEW_REQUEST_ANSWERED` names the request and the items the agent left to the
person, which the gate's `requestAnswer` keeps (`messageId`,
`decisionItems`), so accepting each of their answers ends the wait. Startup refuses a
decision whose review is not the gate's, or whose request is not one of the
task's messages sent after that review holding that item. The tree a review
reads is pinned under its run before the run starts and recorded with its
start.

Task payloads also hold review finding decisions
(`AgentReviewGateProjection.findingDecisions`): a dismissal with its reason and
optional note, or a restore. They also carry review rounds: a chat
message's `reviewRequest`, the `REVIEW_REQUEST_ANSWERED` event and the review
gate's `requestAnswer`, the `REVIEW_SNAPSHOT_RECORDED` event and the gate's
`reviewedTreeSha` (the tree lives in `<profile>/review-snapshots`, a private
bare repository per source repository, never in the user's repository), a
review result's `resolvedFindings` and findings'
`previousFindingId`, and the `DEFERRED` dismissal reason. The read-only copy that a
side chat reads is not durable state: `ReadOnlySnapshotService` owns it and sweeps it
at startup.

`WorktreeRecord.ownership` distinguishes Task Monki-managed worktrees from
external checkouts: an import stores `EXTERNAL` in the same payload. No separate import table exists.
Import commits the task, iteration, worktree, initial Git evidence, and events
through one existing Task-store transaction. Failed admission leaves no partial
task graph. Serialized admission resolves duplicate imports, including archived tasks.
Comparison and reconnect changes use the same transaction boundary for current
worktree, iteration, and evidence updates. Historical observation and run paths remain unchanged.

SQLite `PRAGMA application_id` identifies a Task Monki database and
`PRAGMA user_version` identifies its schema. `DatabaseSchema.ts` holds one
complete schema, number 3. A new file gets it in one immediate transaction, with
an integrity check before the version is written. A file with an earlier number
takes the steps that lead to this one (`schemaSteps.ts`). A step only adds tables
and indexes, so no stored row changes:

1. The file has to pass the full integrity and foreign-key checks. A damaged one stays as it is.
2. A verified copy of it goes to `backups/before-<number>-<time>.sqlite3`. Without room
   for it, the host stops with `PROFILE_NO_ROOM`, which says how much is missing.
3. The steps and the new number are one immediate transaction. After a fault or a
   crash the file is what it was, and the version that saved it still opens it.

The newest copy stays for 30 days. Task Monki refuses a file with a number that no step
leads from, a conflicting application id, or unidentified application tables, and leaves
it unchanged.

Where no step leads from a lower number, the desktop app offers **Start fresh**. It
renames the whole `storage` folder to `storage.older-<time>-<id>` in the profile
(`ApplicationPersistenceRecovery.setAsideOlderStorage`) and creates a new one. Nothing
in that folder changes, and this version does not read it. What stands outside
`storage` stays in place: connections and their keys, downloads, trees, Preview data
and the folder of task worktrees. The new database has no record of them.

A saved view keeps the task locations it shows (`Board.locations`) in its payload
only; repositories and phases keep their join tables. `board:create` and
`board:update` require the field, and startup refuses a stored view that names an
unknown location. The column `boards.color` stays from the time when a view had a
color, because a step only adds. A new view leaves it empty, and a view that was stored
with a color opens and loses it as it is saved again.

`provider_connections` has one row per connection: its kind, runtime, state
(`connecting` is never stored: it belongs to the sign-in's process), the account
hash and plan label that the runtime reported at sign-in, and the code of its last
error. A row holds no secret, no key and no account name; the account's name is
read from the runtime and kept in memory. The table's checks refuse an error
without its code. `provider_active_sources` holds the active source of each
runtime: a connection, or `system:<runtime>`. With none, a turn runs on its
runtime's system connection. `runtime_sessions.connection_id` and `account_hash`
and `runtime_runs.connection_id` stand beside their payloads, which hold the same
values: a session's connection and the account it started with, fixed for its
life, and a run's billing (its connection, kind and plan at its start), so
"Billed to" survives a later sign-out.

## Backup And Restore

A complete backup is created in a private staging directory and published only
after verification. It contains:

- a SQLite online-backup snapshot with application id, schema version, size,
  digest, full integrity check, and foreign-key check.
- every live immutable file referenced by that snapshot.
- retained protocol-journal segments for runtime server records in the
  snapshot.
- a verified Git bundle and ownership marker for every managed Design
  repository. The manifest binds the bundle's exact HEAD to the repository
  `head_sha` in the SQLite snapshot. Its saved HEAD reference must resolve to
  that commit. The bundle also includes every Git object required by structured
  Design state. Capture includes shared refs and the main checkout's HEAD,
  excluding transient linked-worktree HEAD aliases. Pending Design commits
  remain reachable through their branches and stored source checkpoints.

Before capture, runtime journal writers flush queued entries. The service hashes
each segment before and after the copy. A concurrent append stops the staged
backup. A retry starts from a new snapshot. Managed-file deletion is blocked
during the backup. A Design repository must be clean, stable during capture,
and still at the exact HEAD owned by the database snapshot. The exact manifest
rejects extra, missing, changed, unrelated, or unsafe files. The service does
not schedule, upload, compress, merge, or expire backups.

Restore first verifies the complete backup. It constructs a new private
`storage` staging root. Then it verifies the SQLite snapshot and restores the
managed Design repositories. It runs `fsck` on each repository. It creates an
empty Design worktree directory.

Verification rejects a backup with another database schema before restore
staging or any live-storage change.

Restore publishes and synchronizes its intent in the staged root before it
moves the live root aside. The marker moves with the staged root during atomic
activation. A known pre-activation failure restores the previous root. An
ambiguous outcome preserves every recovery path and blocks normal startup.

Offline recovery accepts only the backup named by the retained intent. It
re-verifies that backup and the prepared root, then resumes activation under the
profile lease. Startup never resumes restore automatically.

Backups exclude ordinary user repositories, task worktrees, and Design
worktrees. They also exclude Preview runtime objects. Provider history and
external Git or GitHub state are external authority. These items are not application persistence.

These backups are exact local, same-profile recovery sets, not portable exports.
Previewhost's encrypted keystore and retained application data are outside this
backup. Restoring Task Monki's SQLite data does not restore or roll back them.

## Verified Scale Boundary

The work for one more turn of a chat does not grow with the turns before it or with
other tasks, except for passes over the lists that compare objects. Measured in the host
with an agent that answers at once, one more turn needs 0.2 seconds of processor time
in an empty chat and in one with 500 turns, and 0.3 seconds beside 100 tasks with 2,000
turns.

The runtime scale gate cold-loads 100,000 telemetry rows and 100,000 matching
events. It then appends 1,000 telemetry records and changes the application
shutdown latch. The test requires less than 512 MiB of heap growth and a
60-second completion time.

A normal telemetry append writes only the affected rows. One transaction writes
one telemetry row, one event row, and runtime metadata. It does not diff or
rewrite unrelated runtime records. A top-level shutdown-latch change also
updates only its event and runtime metadata. When either operation joins an
existing application transaction, it updates the transaction-local state so
the complete operation commits or rolls back together.

Cold startup still materializes runtime telemetry in memory, and all records of
tasks and runs. This gate is a verified workload, not a storage limit or a pagination claim.

## Change Rules

- Give every mutable value one owner. Do not add a JSON mirror, renderer cache,
  or provider-derived copy of an authoritative SQLite record.
- Store bounded, queryable identity and lifecycle records in SQLite. Store large
  immutable bytes as managed files and keep Git source in Git.
- A change of the stored shape changes `APP_DATABASE_SCHEMA_VERSION` and brings a step from
  the earlier number, which adds and never changes or removes. `schemaSteps.integration.test.ts`
  takes it with a database that a released version saved.
- Keep file publication outside and reference changes inside the smallest
  transaction that prevents partial user-visible state.
- Test transaction rollback and process interruption. `damagedFiles.integration.test.ts`
  damages every managed file of a profile: a new kind of file belongs in it.
- Test payload and index disagreement, the refusal of another schema, and
  concurrent backup activity.
- Test restore verification, activation errors, and external-operation
  reconciliation.

The focused persistence gates are `npm run test:persistence` and
`npm run test:storage`. Storage, startup, or recovery changes also require all
repository gates in `AGENTS.md`.
