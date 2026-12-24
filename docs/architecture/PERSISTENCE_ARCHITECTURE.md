# Persistence Architecture

Date: 2026-08-30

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

| Data | Authoritative owner | Physical representation |
| --- | --- | --- |
| Tasks, boards, repositories, workflow, worktree records, local evidence, Design metadata, task agent drafts and authored instructions | Task Monki domain stores | Normalized SQLite tables |
| Provider servers, sessions, runs, items, interactions, queues, usage, telemetry, operation receipts, and recovery records | The Task Monki runtime store owns its records. Providers remain authoritative for external runtime state. | Normalized SQLite tables |
| Discourse conversations, participants, messages, context, waves, jobs, drafts, and tombstones | Task Monki Discourse store | Normalized SQLite tables |
| Application settings | Task Monki settings store | One revisioned SQLite record |
| Attachment and artifact bytes | SQLite owns identity, reachability, size, digest, and media metadata. `ManagedFileStore` owns byte publication and verification. | Immutable files below `storage/files` |
| Application previews and secrets | Previewhost owns runtime records, retained data, and encrypted secret storage. | Profile-local `preview-runtime` directory, outside Task Monki's SQLite backup |
| Managed Design source | The managed Git repository owns commits, trees, and refs. SQLite owns Task Monki's repository and Design records. | Git repositories below `storage/design-repositories` |
| Code each review read | A private bare Git repository per source repository owns the trees and the refs that keep them. The review gate records each tree's id. | Profile-local `review-snapshots` directory, outside Task Monki's SQLite backup |
| Redacted provider protocol diagnostics | The runtime server record owns retention. The journal owns bounded byte segments. | NDJSON below `storage/protocol-journals` |
| User repositories, ordinary task worktrees, Git remotes, GitHub, provider processes, and Preview runtime objects | Their external systems | Task Monki observes and reconciles them. It does not copy them into application persistence. |

Many SQLite records retain a complete JSON payload and typed columns for
relationships and indexes. For these tables, the payload is the logical record.
The columns are constrained projections. The Task and runtime mappers verify
their indexed columns and joins against each payload. A disagreement stops the
load. Discourse loaders verify their focused relationship and integrity rules.
Runtime records are not duplicated into Task-owned tables. `SqliteTaskStore`
joins the runtime projection for existing callers without persisting
that projection.

Runtime events are a bounded recent diagnostic stream, not the durable owner of
operation idempotency. The runtime store retains at most 200,000 events and
compacts the oldest row in the same transaction that appends a new one. Event
ordinals remain monotonic. `operation_receipts` owns replay and conflict
detection independently of that retention window. Task-, Discourse-, and
prompt-refinement-owned receipts remain until their owner is purged. The two
application-wide streams (shutdown state and ownerless telemetry) each use an
independent bounded receipt window.

The renderer is not an application-data store. Its only `localStorage` record
is `task-monki.workspace-layout.v1`, which contains collapsible-panel, panel
width, and Design layout preferences. Tasks, settings, workflow, runtime,
Discourse, Preview, artifacts, and attachments remain main-process data.

### Task agent instructions

`Task.agentDraft` owns the persisted composer draft. `task_instructions` holds
authored instruction text and admission receipts. It does not copy runtime turn status or provider messages. Each instruction belongs
to one task, iteration, worktree, source run, and session. The client message ID
prevents repeat submission of an accepted instruction.

Queue insertion and matching draft clearing share one transaction. Follow-up
admission reserves the runtime run ID before calling the existing start path.
After a crash, that ID determines whether a turn was admitted. Task startup holds
queued instructions and marks unconfirmed live steering uncertain. It never
automatically resends a potentially delivered instruction.

The queue allows 20 pending instructions. Text and drafts allow 65,536 characters;
each task retains at most 1,000 authored instructions. Runtime history keeps its
existing storage limits. No provider or Git operation runs inside an instruction
transaction.

## Profile Layout

The desktop app keeps all of its data in one folder of its own, `Task Monki Data`
in the system's folder for application data. Electron main sets it before anything
reads it, so the database, settings, managed files, keys and links share it.
`--user-data-dir` names another folder. Versions up to 0.5.0 keep their data in
the folder `Task Monki`. This app neither reads nor changes that folder.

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
  backups/
    backup-<timestamp>-<id>/
  review-snapshots/
  connections/
    <connectionId>/
  connection-keys.json
  programs/
    <name>/<version>/
    .partial/
```

`design-worktrees` are derived data.
Managed Design repositories are durable. Registered-repository Design commits
remain in the registered Git repository; profile backups do not include that
external repository or uncommitted worktree edits. The host keeps ordinary task
worktrees outside this persistence root, in `~/.task-monki/worktrees`
(`taskWorktreeRoot`), a folder that no system cleanup empties. Preview runtime data and Discourse
execution workspaces are also outside this root. SQLite stores their durable
identities and outcomes where required.

`review-snapshots` is derived data: backups leave it out, and a review whose
tree is missing compares the changed files instead of the exact code.

`connections/<connectionId>/` is each connection's own home, mode
0700: the runtime's `CODEX_HOME` or `CLAUDE_CONFIG_DIR`, which holds a plan's
sign-in and the connection's sessions, and never a key. The runtime owns it;
Task Monki creates it, keeps it on Disconnect, and removes it on Forget.
Profile backups leave it out, as they leave out everything outside `storage`.
`connection-keys.json` (0600) is Electron main's: each key connection's key as
`safeStorage` ciphertext with its last four characters. The host borrows a key for one launch and never stores it.
The file is not application persistence, and a restore does not touch it.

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
   version, or creates the schema in a new file. Then it runs SQLite integrity checks.
5. The runtime store loads and verifies its records and artifacts. It retries
   garbage collection and reconciles retained protocol journals. The settings
   store initializes. The Discourse store verifies database access.
6. The service loads and verifies Design drafts. It registers retained
   attachment drafts. Then the Task store loads and verifies its records and
   managed files. It retries garbage collection and reconciles owned files.
7. The service uses the recovery order in `CRASH_RECOVERY.md`. It verifies
   lazily loaded Discourse records before use. Previewhost reconciles its own
   runtime records and validates secret storage independently.

A missing database is valid only for a new profile or an empty first-start
directory skeleton. Startup preserves all suspicious residue and fails closed.
It never turns interrupted restore state into a new empty profile.

An integrity, identity, schema, relationship, or startup-loaded managed-file
failure aborts startup. Other managed bytes are verified before use and fail
closed. Task Monki does not
silently repair payloads, adopt unreferenced files, or reinterpret an
unidentified database. External mutations can have succeeded before a stop.
Task Monki observes them through their owning systems. It never replays an
interrupted local record.

`ApplicationPersistenceRecovery` is the offline recovery owner. Restore and
quarantine acquire the same profile lease used by the live application, so all
live database handles must be closed. Quarantine atomically renames the complete
live `storage` directory and performs no automatic salvage or replacement.
These core recovery operations have no end-user interface. Startup does not
restore or quarantine data automatically.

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
review draft `includedDiscussionIds`. A request sent before the task's first
turn, and the instruction that starts the first coding turn on an imported
checkout or an opened pull request, are stored as that turn's `FOLLOW_UP`
instruction. Task events record the person's writes to a pull request:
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
person, which the gate's `requestAnswer` keeps (`instructionId`,
`decisionItems`), so accepting each of their answers ends the wait. Startup refuses a
decision whose review is not the gate's, or whose request is not one of the
task's messages sent after that review holding that item. The tree a review
reads is pinned under its run before the run starts and recorded with its
start, and an Ask `subject` may also be a walkthrough section (`STAGE`), a
changed file (`FILE`) or a pull request discussion (`THREAD`).

Task payloads also hold review finding decisions
(`AgentReviewGateProjection.findingDecisions`): a dismissal with its reason and
optional note, or a restore. They hold the `SIDE` message role with `threadId`, `snapshotTakenAt`,
`snapshotOmittedFileCount` and an optional Ask `subject` (a finding or lines),
the `SIDE_QUESTION` run mode, the `SIDE` session role, and the
`WORKTREE_SNAPSHOT` read-root kind. They also carry review rounds: a follow-up
message's `reviewRequest`, the `REVIEW_REQUEST_ANSWERED` event and the review
gate's `requestAnswer`, the `REVIEW_SNAPSHOT_RECORDED` event and the gate's
`reviewedTreeSha` (the tree lives in `<profile>/review-snapshots`, a private
bare repository per source repository, never in the user's repository), a
review result's `resolvedFindings` and findings'
`previousFindingId`, and the `DEFERRED` dismissal reason. A side question's snapshot is not durable state;
it is owned by `ReadOnlySnapshotService` and swept at startup.

`WorktreeRecord.ownership` distinguishes Task Monki-managed worktrees from
external checkouts: an import stores `EXTERNAL` in the same payload. No separate import table exists.
Import commits the task, iteration, worktree, initial Git evidence, and events
through one existing Task-store transaction. Failed admission leaves no partial
task graph. Serialized admission resolves duplicate imports, including archived tasks.
Comparison and reconnect changes use the same transaction boundary for current
worktree, iteration, and evidence updates. Historical observation and run paths remain unchanged.

SQLite `PRAGMA application_id` identifies a Task Monki database and
`PRAGMA user_version` identifies its schema. `DatabaseSchema.ts` holds one
complete schema, number 1. A new file gets it in one immediate transaction, with
an integrity check before the version is written. No step changes an existing
schema: Task Monki refuses a file with another number, a conflicting application
id, or unidentified application tables, and leaves it unchanged.

A saved view keeps the task locations it shows (`Board.locations`) in its payload
only; repositories and phases keep their join tables. `board:create` and
`board:update` require the field, and startup refuses a stored view that names an
unknown location.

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
"Billed to" survives a later sign-out. A Discourse job records its run's billing
as it is linked to its run, once, in its payload.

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
worktrees. They also exclude Preview runtime objects,
and Discourse execution workspaces. Provider history and external Git or GitHub
state are external authority. These items are not application persistence.

These backups are exact local, same-profile recovery sets, not portable exports.
Previewhost's encrypted keystore and retained application data are outside this
backup. Restoring Task Monki's SQLite data does not restore or roll back them.

## Verified Scale Boundary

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

Cold startup still materializes runtime telemetry and events in memory. This
gate is a verified workload, not a storage limit or a pagination claim.

## Change Rules

- Give every mutable value one owner. Do not add a JSON mirror, renderer cache,
  or provider-derived copy of an authoritative SQLite record.
- Store bounded, queryable identity and lifecycle records in SQLite. Store large
  immutable bytes as managed files and keep Git source in Git.
- A change of the stored shape changes `APP_DATABASE_SCHEMA_VERSION`. That change
  also decides what happens to a file with the earlier number. Today it is refused.
- Keep file publication outside and reference changes inside the smallest
  transaction that prevents partial user-visible state.
- Test transaction rollback, process interruption, and corrupt or missing
  managed bytes.
- Test payload and index disagreement, the refusal of another schema, and
  concurrent backup activity.
- Test restore verification, activation errors, and external-operation
  reconciliation.

The focused persistence gates are `npm run test:persistence` and
`npm run test:storage`. Storage, startup, or recovery changes also require all
repository gates in `AGENTS.md`.
