# Codex App Server Architecture

Date: 2026-12-25

This document describes the Codex runtime adapter. The provider-neutral runtime
registry and cross-runtime invariants live in
`docs/architecture/AGENT_RUNTIME_ARCHITECTURE.md`.

## Goal

The Codex integration runs AI coding work through a long-lived Codex App Server
while Task Monki remains authoritative for local evidence and workflow state.

Task Monki owns:

- task records and workflow phases;
- isolated task worktrees and branches;
- Git snapshots, dirty fingerprints, and diff artifacts;
- GitHub branch, PR, check, review, and merge evidence;
- local acceptance and Done transitions.

Codex owns:

- App Server lifecycle;
- provider threads and turns;
- provider items, approvals, plans, settings, usage, and subagent events;
- model catalog and supported reasoning efforts.

Each session update has its own operation identity, retained across retries of
that update. Re-entering a previous status is a new observation, not a replay of
the earlier transition. If an inbound request cannot be materialized, Task Monki
returns a protocol error so the provider does not wait indefinitely for a UI
interaction that was never created.

## Process topology

Task Monki uses one Codex App Server process for the person's own login and one for
each connected account (Runtime resolution, below).

```mermaid
flowchart LR
  UI["Renderer"] --> IPC["Typed IPC / API client"]
  IPC --> Service["TaskManagerService"]
  Service --> Orchestrator["AgentOrchestrator"]
  Orchestrator --> Adapter["AgentRuntimeAdapter"]
  Adapter --> Codex["CodexAppServerAdapter"]
  Codex --> RPC["CodexRpcClient"]
  RPC --> Server["resolved codex app-server stdio transport"]
  RPC --> Journal["Protocol journal"]
  Orchestrator --> RuntimeStore["SqliteAgentRuntimeStore"]
  Codex --> RuntimeStore
  Journal --> RuntimeStore
  Service --> TaskStore["SqliteTaskStore domain state"]
  Service --> Git["GitSnapshotService"]
  Service --> GitHub["GitHubService"]
```

Reasons:

- App Server already supports many provider threads.
- Authentication and model catalog belong to a process, so each account has its own.
- Per-turn working directory, sandbox, approval, network, model, and reasoning
  settings keep task execution scoped.
- One process makes request correlation and recovery easier.

The integration follows the public
[Codex App Server contract](https://learn.chatgpt.com/docs/app-server): initialize
once per connection, use version-matched generated schemas, stream thread/turn/item
notifications, and gate experimental methods through negotiated capability. The
stdio transport remains the production default; unsupported experimental
WebSocket transport is not used.

## Important records

`SqliteAgentRuntimeStore` owns provider sessions, runs, items, interactions,
observations, artifacts, and journal metadata.
`SqliteTaskStore` owns Task and workflow domain records.

- `Task`
  - User intent, workflow phase, current implementation-side run, worktree,
    projections, and evidence pointers. Composer-created tasks may also retain
    an opaque creation token and normalized-request fingerprint so a lost create
    response resolves to the same durable task rather than consuming its draft
    twice.
- `Repository`
  - Stable domain identity plus the mutable local checkout path, availability,
    and observed Git metadata. Tasks and worktrees reference the repository ID.
- `Board`
  - A named saved filter containing repository IDs, workflow phases, and a
    presentation color. It does not contain task membership or workflow truth.
- `RunRecord`
  - One turn: of a chat (`chatId`), a review, a Design, or a provider-origin child
    run. A branch from an answer is a new `Task` with its own runs, not a run inside
    the source task.
- `AgentSessionRecord`
  - Provider thread/session metadata. Primary sessions belong to the task's main
    chat. Side chats, the Preview's chat and reviews use `SIDE`, `PREVIEW` and
    `REVIEW`.
- `AgentServerInstance`
  - Codex App Server process state, runtime version, schema hash, and status.
- `AgentProtocolJournal`
  - Bounded append-only NDJSON segments for structurally redacted protocol
    debugging. Segment zero keeps the unnumbered server journal path; rotated
    references carry an explicit segment. Complete old segments are pruned at
    the per-server retention bound. Across every runtime, only the eight newest
    unreferenced terminal server records are retained; referenced and
    nonterminal servers are protected. The store removes a collected server
    record durably before its serialized journal cleanup, and startup
    reconciles safe orphan segments. Debug history is therefore neither a
    lossless provider transcript nor a permanent audit log.
- `StatusProjection`
  - Compact UI-facing state derived from Task Monki domain events.
- `TaskAttachmentRecord`
  - Path-free durable metadata for one app-managed task input. Immutable
    task-owned files live outside Git worktrees and are reverified before
    provider delivery.
- `RunRecord.attachmentSubmissions`
  - Path-free evidence recorded only after `turn/start` succeeds. It identifies
    the verified selection, transport, and provider-turn correlation. It does
    not assert that the model read or used the files.

## Codex adapter responsibilities

The adapter must:

- resolve, launch, and initialize a compatible App Server runtime;
- probe Codex App Server support by capability rather than rejecting runtimes
  solely because their version is newer than the generated protocol baseline;
- start the embedded App Server from Task Monki's core app settings. The default
  is local-only: apps disabled, web search disabled, and discovered MCP servers
  disabled through per-server runtime config overrides so local coding turns do
  not inherit unrelated user/plugin tool processes;
- allow explicit settings opt-in for cached or live Codex web search, all
  configured Codex MCP servers, and Codex apps/connectors when a task needs
  those external tools in packaged Electron. When MCP is disabled, both hosts
  abort before App Server launch unless every enabled MCP entry can be
  discovered and explicitly disabled. Browser development forces all three
  modes off and rejects enable attempts;
- validate settings reported by thread start/resume/fork responses before
  persistence or a subsequent turn/review operation. In browser development,
  an unsafe response or live settings notification latches the adapter closed
  and stops the process before any storage wait;
- avoid copying MCP environment values into stored App Server argv records when
  building those runtime config overrides;
- opt out of the parts of items that nothing shows (reasoning, plan text, diffs,
  file changes, tool progress). It takes the words of an answer and the output of
  a command, which a chat shows as they come;
- discover account, models, supported reasoning efforts, and settings;
- create, attach, and read provider sessions;
- map native thread fork only through the optional session-fork operation;
- start the turns of chats, Designs, and shared read-only turns;
- give a message to the running turn, and report which message Codex read;
- list the skills that a message can call;
- correlate provider thread IDs, turn IDs, item IDs, and request IDs;
- materialize useful provider events into Task Monki records;
- keep structurally redacted protocol traffic in the journal;
- recover or locally reconcile when provider delivery is ambiguous;
- resolve attachment records only from Task Monki storage, reverify their
  immutable task-owned files, use native `localImage` inputs when appropriate,
  and persist path-free submission
  evidence on the run without claiming model consumption.

The adapter must not:

- decide Task Monki workflow phase by trusting provider text;
- treat provider debug state as local evidence;
- let detached review runs replace the implementation run;
- expose experimental protocol features without explicit capability gates;
- accept renderer-supplied or canonical managed-attachment paths, or claim generic
  App Server file or PDF support that the live protocol does not provide.

The complete attachment storage, delivery, cleanup, and security contract is in
`docs/architecture/ATTACHMENT_LIFECYCLE.md`.

## Attachment protocol boundary

The generated Codex protocol currently exposes `text`, `image`, `localImage`,
  `skill`, and `mention` user inputs. It does not expose a generic file or PDF
turn input. Task Monki therefore sends supported images through `localImage`
after reverifying the immutable task-owned file. It provides every
other file through an untrusted-data prompt manifest. A qualified runtime
uses the exact read-only managed path. Runtime discovery verifies the required
permission-profile contract. Task-owned files remain outside Git worktrees and are reused
across runs and reviews. Codex reads a PDF or another binary file with its own
tools, inside its sandbox. Task Monki extracts nothing from it.

For scoped execution, the adapter supplies a complete, collision-resistant
permission profile through the existing thread-local config layer. It grants
`:minimal`, the exact worktree, and exact verified task attachment files.
On macOS it also permits reading the system OpenSSL configuration file, which
Node requires even for local syntax checks.
For every restricted implementation or review session, the adapter also
resolves and canonicalizes the
worktree's Git directory and common Git directory, proves that the worktree is
registered to the selected repository and uses that repository's common Git
directory, and grants only that exact common directory read-only. The cwd and
sole runtime workspace root remain the task worktree. Missing, symlinked, or
unrelated Git metadata fails before provider input. Unrelated prunable
worktree registrations are ignored; the active worktree must still resolve and
match exactly. Restricted subprocesses use the already resolved concrete Git
executable in a non-login shell, ignore system and user Git configuration,
disable optional Git locks, and resolve Git's excludes file to the null device.
The concrete Git directory is added to the App Server process environment before
Codex adds its own tool directories. Native bundles with a sibling `codex-path`
directory also include those companion tools. Thread configuration preserves that PATH.
With scoped filesystem access, shell discovery such as `command -v node` can
fail even when Codex permits a command that invokes Node. Tool verification must
observe the actual command result, not infer availability from that lookup.
Shared read-only turns (agent reviews, prompt refinement and Preview recipe
generation) additionally isolate home
and XDG configuration inside their working directory. Their task checkout roots
get the validated common Git directory read-only, and so does the read-only copy
that a side chat reads, which is a registered worktree of the same repository;
implementation sessions retain their ordinary home environment so
unrelated developer tools keep working. This avoids macOS `xcrun` cache
failures and out-of-sandbox Git metadata access without adding writable roots.
Full access instead selects Codex's documented `:danger-full-access` built-in;
Task Monki does not label a worktree-scoped custom profile as unrestricted.
Every turn's shell, Full access included, gets the agent's Git, gh and glab settings
in `shell_environment_policy.set` (see the runtime architecture's agent
environment). Codex 0.141 builds the shell's environment from `inherit`, then
`exclude`, then `set`, then `include_only`. So `set` outlasts the person's
`inherit` and `exclude`, and `ignore_default_excludes = false`, which drops
every `GIT_CONFIG_KEY_n`. A Full access turn sets the entries one by one,
keeps the rest of the person's own shell policy, and clears its
`include_only`, which would drop them.
Multi-agent V1/V2 and memories are disabled in both configurations. Runtime
discovery proves the custom-profile surface with a disposable ephemeral thread
before selecting a Codex binary.

Reviews, side chats, chats without a task, prompt refinement, and the Preview agent
use Task Monki's read-only policy.
A Full access implementation selection does not make a review unrestricted.
The review uses the isolated read-only profile plus the validated Git common directory.

Thread create, resume, fork, each ordinary turn, and recovery require the returned profile.
They also require the sole runtime workspace root before provider input.
Sandboxed thread responses must attest the requested command network permission.
Live settings drift terminates the provider and fails active runs.
Attachment reads need no separate permission escalation or path expansion flow.
Before each read-only thread starts or resumes, the adapter finds each enabled
MCP server and disables it in that thread. If discovery fails, the turn does not start.

Codex reviews, prompt refinement, and the turns of every chat use ordinary
`turn/start` requests.
The adapter does not expose separate review or refinement workflow methods.
For reviews, side chats, the Preview's chat and prompt refinement,
`AgentOrchestrator` records repository state before delivery. It compares that state
after terminal output and fails a changed or unreadable turn. Task Monki leaves
detected repository changes in place as evidence. Turns of the Preview's chat run in
a read-only copy of the worktree with the `inspect_preview` and
`propose_preview_configuration` dynamic tools; proposals reach the project only
through the reviewed draft.

An empty local Codex session can bind its first exact attachment scope before
the first provider prompt. The store permits this only before materialization
and before any provider turn ID exists.

Codex keeps a loaded thread's permissions. A resume with others can answer with the old ones, without an error.
The name of a profile holds a hash of what it allows, so each turn asks one question: does the thread run with
the profile that the turn needs? If not, the adapter lets go of the thread with `thread/unsubscribe`, waits for
`thread/closed`, and opens the same thread again with `thread/resume`. The chat keeps its session and its memory.
This covers every change of access, of the network and of the files that a thread can read, also to and from Full access.

- Each thread has `thread_unload_delay_secs = 0`. Codex's own default closes a thread a minute after it was let go.
- A command that still runs in the background of the thread ends with it. A thread that was copied from it goes on.
- If the thread does not close in time, the message is not sent and can be sent again. Nothing else ends.
- If Codex opens the thread with another profile than the one asked for, the message is not sent, that thread stays closed
  until the app starts again, and the App Server ends. The turns of other chats on it end as lost, and the next turn starts
  a new one. Only in browser development does an unsafe answer latch the adapter closed.

If the permission scope is unchanged and the thread is loaded on the current App
Server instance, the next turn sends `turn/start` alone. The adapter
records which App Server instance attached each thread. A thread is not loaded
when that instance is gone or replaced, when Codex reports it closed or not
loaded, or when the adapter let go of it. Such a thread is resumed with
`thread/resume` first.

Full access remains available with or without attachments. It requires the
runtime to attest the exact `:danger-full-access` profile and sole Task Monki
worktree root. Full access does not claim to confine managed files. The user's
network choice also remains unchanged. In packaged Electron, attachments do
not override the user's Codex web search, MCP server, or app settings.
Enabling an integration is an
explicit decision to trust it with task content, including attachment content
the agent supplies to it. Exact file permissions and path checks do not confine
a same-user integration process or prevent an enabled external tool from
transmitting content. Browser development retains its independent fail-closed
rule that forces all three integration modes off.

Codex serializes a submitted `localImage` into an image data URL in its
model-facing conversation history. Task Monki protocol journals replace
attachment input and managed paths before durable storage. Codex history and
provider telemetry can still retain delivered content, so Task Monki makes no
complete-erasure claim. Normal task snapshots, interaction
requests, approval decisions, and submission evidence remain path-free.
External provider permission paths are redacted and declined. The Debug view
shows the path-free submission record, not proof of model consumption.

Private managed storage, atomic synchronized writes, startup reconciliation,
the HTTP/Vite token boundary, Electron sender guards, and
transport resource limits are Task Monki responsibilities, not provider
capabilities. They are defined in the attachment lifecycle document rather
than inferred from Codex events.

## Chats

`docs/workflows/CHAT.md` describes chats for every runtime. This section holds what
is Codex's own.

- **Standing rules.** `thread/start`, `thread/resume` and `thread/fork` carry the
  session's standing rules as `developerInstructions`. A message goes as its own
  words.
- **A message during a turn.** `turn/steer` takes the message under its Task Monki id
  (`clientUserMessageId`). When Codex records a user message with that id, the
  adapter emits `chat.message.read`: Codex read it. The Preview's chat takes no
  message during a turn.
- **Copies.** `thread/fork` with `lastTurnId` copies a thread as it was after any
  finished turn. A side chat, a branch and going back use it. The source thread
  stays loaded and goes on.
- **Commands.** `/` lists the skills that `skills/list` finds for the session's
  folder. Codex calls one by its name after a `$`. It also lists `/compact`.
- **`/compact`.** A message that says only this goes as `thread/compact/start`. Codex answers
  at once and then starts a turn of its own, which holds one `contextCompaction` item. The
  adapter takes the thread's next `turn/started` as that turn. From there on Stop, the end
  and a lost App Server are those of every turn. Without that `turn/started` in time, the
  outcome is not known, as with a lost `turn/start` answer. A second request would interrupt the first
  and start over, so the chat sends none while one waits or runs.
- **Tools.** A main chat gets the tools between chats as dynamic tools while the
  person allows them (`CHAT_CLIENT_TOOLS`). The Preview's chat and Designs get
  their own set. A side chat gets none.
- **Stop.** An interrupt that Codex does not confirm ends the App Server at a
  deadline. **End it** in the chat ends the App Server at once, and every turn on that
  account ends with it.

## Usage limits

The adapter reads `account/rateLimits/read` once for each App Server and account. After
that it takes `account/rateLimits/updated`, which each turn brings and which can leave out
a window (`mergedRateLimits`). Only the limit `codex` counts. `codexErrorInfo:
"usageLimitExceeded"` names no time, so a stopped turn gets the end of the last window that is
used up.

## Turn modes

- `IMPLEMENTATION`
  - First turn of a task's main chat.
- `FOLLOW_UP`
  - Every later turn of that chat, a review request included.
- `ANALYSIS`
  - Turn of a chat without a task. It only reads.
- `SIDE_QUESTION` and `PREVIEW`
  - Turns of a side chat and of the Preview's chat. They read a copy.
- `DESIGN`
  - Turn of a Design.
- `REVIEW`
  - Detached read-only quality gate. It inspects the current diff and stores
    `projection.agentReview`.
- Provider-origin child runs
  - Observed child/subagent activity. These do not replace the task workflow.

Provider spawn and thread-parent evidence establish child lineage. Collaboration
message recipients can be roots or siblings; later messages retain known
lineage. Observations cannot change an app-owned session's role. A child's
spawning run remains historical when a new App Server observes its status.

Read `docs/workflows/AGENT_REVIEW_WORKFLOW_LIFECYCLE.md` before changing review
mode or follow-up behavior.

## Local preview control plane

Preview execution is a separate Task Monki-owned domain. It is not an agent run
mode, workflow transition, or provider-evidence stream. When a recipe is
missing, the Preview's chat can propose
YAML. The provider output does not become Preview evidence and does not change
Preview authority. The Preview manager, graph, native
launcher, managed OCI and Compose runtimes, encrypted vault, loopback gateway,
store records, stop-only reconciliation, and renderer projection have their own
authority and shutdown boundaries.

The canonical current description is
[Preview Architecture](architecture/PREVIEW_ARCHITECTURE.md). Repository
authors and users should read the [Preview Guide](PREVIEW_GUIDE.md). Those
documents define native and Compose behavior, capability approval, source
generations, private inputs, attached dependencies, exact ownership, destructive
cleanup, shutdown, and recovery without duplicating the App Server lifecycle
here.

Graceful app quit fences new service actions and starts the Preview and Codex
runtime owners' single-flight shutdown paths together. App Server shutdown
cancels pending startup/restart work, drains RPC handling, removes process
listeners, and terminates its portable child process tree. Preview shutdown
independently cancels and joins generation work, watches, sockets, and cleanup.
Preview events never update `Task.workflowPhase` or the agent projection.

The Codex process is also launched behind the application-wide IPC owner
boundary. If the host process is killed before graceful shutdown runs, the
owner stops the exact Codex process group. On the next start, the adapter still
reconciles durable session, turn, interaction, and run evidence; it does not
infer a provider result from process disappearance or resend ambiguous input.

## Renderer and development-host trust

The Electron renderer runs with context isolation and sandboxing, without Node
integration. A local CSP permits only packaged renderer assets and the exact
development WebSocket origin when applicable. Typed IPC rejects messages that
do not originate from the expected main frame, and the main process blocks
renderer navigation, popup creation, permission requests, and unexpected
external targets. The renderer reaches the host through a MessagePort that
main hands only to that trusted main frame; the page accepts a port only from
its own window.

The browser development host is a distinct loopback boundary. Its API requires
a short-lived private token transferred to Vite through a one-use local lease,
plus the exact Host, renderer Origin, and Fetch Metadata. It bounds JSON bodies
and event streams and closes both during process shutdown. Browser-hosted agent
runs are non-escalatable: network access and external Codex tools are forced
off, and unsafe persisted settings are refused. Deterministic seed hosts keep
the provider inert so synthetic provider records cannot start a live Codex
process.

### Renderer reads and invalidations

The desktop MessagePort and browser HTTP transports expose the same client
read boundaries:

- a compact board snapshot containing task-card and actionable Inbox data;
- a selected-task detail snapshot containing that task's ownership graph plus
  the compact cross-task Preview route catalog needed by the detail view.

Both reads are derived directly from the store's immutable published state. The
full durable snapshot remains an internal service, test, and diagnostic
boundary; it is not a renderer API. Board and detail requests have independent
generations so an older completion cannot replace newer UI state. Opening or
deleting a task always reconciles fresh task detail before the UI acts on
worktree or Git evidence.

Task detail bounds run final messages and nested provider item/event payload
strings to 128 KiB per field for display. Excerpt metadata identifies the
original and displayed byte counts and whether a bounded retained artifact is
available. Arbitrary provider fields do not claim a complete artifact. Durable
records remain unchanged, and behavior-producing actions use structured
findings or an explicitly loaded retained artifact rather than excerpt text.

App-update events are compact invalidations shared by Electron and browser
transports. Output and routine activity are volume signals; authoritative state
transitions, including ambiguous or recovery-required mutations, use
`run.state.updated` and promptly invalidate the board plus matching open
detail. App-scoped fallback invalidations refresh both the board and any open
detail. An open detail also refreshes when another task changes Preview route
availability because the detail owns the compact cross-task route catalog.
The browser uses polling only while its EventSource connection is unavailable;
native EventSource reconnect remains active, and a reopened stream stops the
poller.
Only direct-render events, such as a Design's progress and the agent's own words,
retain their bounded payloads in the client event projection.

## Settings

Task and review execution settings stored on task/run records include:

- model;
- reasoning effort;
- sandbox;
- approval policy;
- approval reviewer;
- network access.

Settings are validated against the live model catalog before a turn starts. An
explicit model must match that catalog exactly, including after one forced
refresh; only an omitted or `default` selection may use the provider default.
Renderer settings update the exact runtime and model for implementation, prompt
refinement, the Preview agent, and review. They do not replace a missing
explicit Preview model with another model.

App-level user preferences are separate from `SqliteTaskStore`. The Electron
and development hosts receive the same SQLite-backed `AppSettingsStore` from
`ApplicationPersistence`. These settings include:

- theme preferences;
- first-launch setup completion;
- default implementation, prompt-refinement, Preview-generation, and review models;
- selected repository ID for the new-task default;
- how many agents work at once, whether agents use other chats, and notifications;
- automatic installation of a downloaded desktop update on normal quit;
- Codex external tool modes for web search, MCP servers, and apps;
- the external executable path preference for Git;
  other registered runtimes use PATH or their documented environment override;
- the persisted high loopback port used by the local preview gateway.

Empty executable paths mean Auto-detect. The host resolves and probes
executables live; resolved paths and detected versions are not persisted. Git
and at least one ready agent runtime are required.
The executable environment variables `TASK_MANAGER_GIT_PATH` and
`TASK_MONKI_CODEX_BIN` act as debug overrides ahead of saved settings.

Repository records and boards belong to `SqliteTaskStore`, not app settings.
All structured stores share one versioned application database. Startup
validates stored records before current-state
reconciliation such as resolving an interrupted provider turn. See
`docs/architecture/PERSISTENCE_ARCHITECTURE.md` for the storage boundary.

Codex Auto-detect status may display the resolved `codex` path, but that
auto-discovered path is not passed as an explicit App Server runtime. In Auto
mode, App Server startup leaves the executable unset so capability-based
runtime resolution can scan all candidates and choose a compatible runtime.
Saved custom paths, constructor overrides, and `TASK_MONKI_CODEX_BIN` are
intentional and are passed explicitly.

After App Server startup resolves a compatible runtime, all Codex turns use that active server.
They must not fall back to an unrelated `codex` earlier on `PATH`.

## Runtime resolution

Task Monki resolves a Codex executable before launching a long-lived App
Server, one per connection: the system connection's ("Your Codex
login", the person's own `~/.codex`) and one in each connection Task Monki
signs in, with `CODEX_HOME` in that connection's own home. The order is the
same for every connection: a path named in Settings › Agents, then
`TASK_MONKI_CODEX_BIN`, then the person's own Codex, then the download. When a
path or the variable names a Codex, that is the only one probed: nothing on
`PATH` or in a bundle runs, not even for its version, and a named one that is
missing or incompatible fails instead of falling back. The person's own is every
`codex` on `PATH`, then known bundled runtimes such as Codex Desktop and the
OpenAI Codex VS Code extension.

The version of the generated bindings (`CODEX_PROTOCOL_RUNTIME_VERSION`) is the
oldest Codex that runs. An older one starts no App Server, and a newer one runs
when it passes the probe. The downloaded Codex takes the place of one that does
not run. A named one has no such replacement: it is refused with
`RUNTIME_TOO_OLD` or, where it lacks a method the adapter calls,
`RUNTIME_TOO_NEW`. Both say to choose another executable in Settings › Agents, and one too old
names its version and the oldest that runs. A named one that is there but does not say its version
could not run; only a path without a file is not found. Regenerating the bindings is a change of its own.

Automatic discovery does not fail on the first stale binary. Each candidate is
probed with `--version` (for up to 20 s, `VERSION_PROBE_TIMEOUT_MS`: macOS checks a program for several seconds at its first start), then with an isolated temporary `CODEX_HOME` and
working directory, `initialize`, and the JSON-RPC methods the adapter needs. The
probe does not load project instructions or grant access to a user repository. The first compatible
automatically discovered runtime, in discovery order, is selected; none after it
is probed. An explicit configured runtime is treated as intentional and must
itself be compatible.
`CODEX_HOME` belongs to the versioned Codex child-environment contract; it is
not part of Task Monki's portable process base and is never forwarded to
ACP children.
The selected runtime, every probed candidate's version, rejected candidates,
missing capabilities, and probe failures are persisted on the App Server instance and
shown only in provider diagnostics/debug surfaces.

The App Server starts as `codex app-server --stdio`.

Codex protocol detail:

- Task Monki initializes both the compatibility probe and the selected App
  Server with `experimentalApi: true`. The generated protocol binding marks
  `item/tool/requestUserInput` as experimental, so this explicit negotiation
  is required for typed mid-turn questions. Task Monki's runtime capability
  catalog continues to report user-input requests as experimental; enabling
  the protocol family does not make unknown experimental requests supported.
- The turns of every chat select Codex's interactive `plan`
  collaboration preset on `turn/start` because that is
  the native surface that exposes `request_user_input`. Explicit developer
  instructions say that the turn may work, or that it may read and has to answer.
  The profile instructions of a Design run travel in the same field. Shared
  read-only turns use the ordinary turn protocol without interactive controls.
- `turn/start` has a first-class `effort` field.
- `thread/start`, `thread/resume`, and `thread/fork` do not; they must pass
  `model_reasoning_effort` through the request `config` object.
- `thread/start` allocates an empty thread on the current App Server but does
  not create a resumable rollout. The first `turn/start` therefore uses the
  newly attested thread directly; calling `thread/resume` first fails with
  `no rollout found for thread id` on the real runtime. The initial permission
  profile includes the exact storage-verified attachment paths needed by that
  first turn.
- An empty thread is reusable only while the adapter retains its permission
  attestation for the current App Server generation. After a process restart
  or a pre-turn profile change, Task Monki replaces the empty thread with a new
  attested `thread/start`. This is safe because no prompt was submitted. Once
  Task Monki is ready to submit the first `turn/start`, it first persists the
  run as starting, then durably fences the session as potentially materialized.
  It drains queued provider notifications and rechecks the live App Server
  generation and exact permission attestation immediately before submission.
  Therefore a pending permission drift blocks provider input, while a lost
  acknowledgement or post-acknowledgement storage failure can only take the
  resume-and-reconcile path; it can never replace the thread and replay the
  prompt. A definitive JSON-RPC rejection may clear the fence only after queued
  evidence is drained, the local run still has no provider turn identity, and
  no provider notification has failed to materialize since the empty-thread
  attestation and submission boundary. Timeout, transport ambiguity, or failed
  evidence materialization retain it. Provider reads never downgrade a durable
  materialization fence merely because a transient response has no turns. A
  later turn on a thread that is not loaded takes the normal
  resume-and-attest path.
- Shared read-only sessions carry their selected reasoning effort in the same
  thread and turn settings as other ordinary Codex turns.
- Prompt refinement requests `ephemeral: true`. The adapter checks the returned
  flag before it sends a prompt. These disposable threads do not retain Codex
  rollout history. Chats, Designs and reviews keep persistent threads.
  Ephemeral threads retain the same model, permissions, and cancellation rules.

Disposable turns still use Task Monki's runtime records during execution.
After terminal settlement and session release, the existing owner-scoped cleanup removes those records.
An acknowledged disposable turn becomes interrupted only after Task Monki confirms that its process stopped.
Task Monki does not resume or resend the lost response.
Uncertain delivery or process termination keeps the recovery records and blocks further work for that owner.
Restart preserves this uncertainty when the previous process cannot be verified.
Ephemeral threads do not promise remote erasure or suppress Task Monki's bounded protocol diagnostics.

## Mid-turn user input

Codex user input is a typed server-request lifecycle, not an assistant-text
convention. Task Monki accepts only `item/tool/requestUserInput`, correlates its
thread, turn, item, and JSON-RPC request ID to the exact active run, and
durably publishes one `USER_INPUT` interaction. The request may contain
provider choices, an allowed custom answer, or free text. Secret-marked
questions remain blocked because Task Monki has no secret-safe response
channel.

An answer is returned once as the response to that same server request. The
outbound response is journaled before the stdio write; a definitive pre-write
failure restores the interaction to pending, while an uncertain write makes
the run recovery-required and is never retried automatically. The interaction
remains `RESPONDING` until App Server emits `serverRequest/resolved`. That
notification also clears a request canceled by turn start, completion, or
interruption before an answer. After the request is resolved, the exact
run/session leave `AWAITING_USER_INPUT` only when no sibling interaction for
the same server ownership remains. Turn completion and interruption retain
their normal terminal authority.

Interactive threads disable `features.send_message_to_user_async` and request
synchronous `request_user_input`. Asynchronous question messages do not expose
the native request/response acknowledgement contract used by this UI. Ordinary
assistant prose is never parsed into an actionable question.

## Recovery rules

Provider delivery can be ambiguous. The app must handle:

- a provider mutation that is acknowledged before Task Monki can durably save
  the provider session, turn identity, or attachment submission evidence;
- stale provider turn IDs;
- `no active turn to interrupt`;
- App Server exit during interrupt or review;
- late protocol errors after a server already reached a terminal state;
- missing terminal events after interruption.

Recovery must prefer a truthful local state over an endlessly running UI. An
acknowledged mutation followed by local persistence failure is not safe to
replay as a new mutation: keep the run in recovery-required state for
reconciliation. If first-turn acknowledgement persistence fails, the durable
pre-submit materialization fence prevents empty-thread replacement and Task
Monki stops the owning App Server process before returning the ambiguity. The
process and client are fenced before Task Monki attempts to persist the final
lost-process diagnostic; even diagnostic persistence failure cannot leave a
reusable client alive. A process that cannot be confirmed stopped latches the
supervisor lifecycle closed. Attachments remain immutable task-owned inputs and
are reused after reconciliation; there is no disposable run-specific
attachment copy. If the provider cannot confirm a terminal event, record the
ambiguity and reconcile locally when the evidence proves the run is no longer
active.

The parts of an answer and of a command's output (`item/agentMessage/delta`,
`item/commandExecution/outputDelta`) are for the screen only. The RPC client passes
them on without a journal record, and `CodexLiveParts`
(`src/core/agent/codex/liveParts.ts`) gathers them, so the adapter reads the run
and sends a `run.output` event at most once in 50 ms, however long the turn is. Of a
command that writes faster, only the newest output is shown. `LiveRedaction` redacts
the text as it comes: a word is shown once it ended, a named value (`TOKEN=…`)
once its line ended. A part is shown nowhere if its run is not under way or is
being stopped, if another connection runs it, or if its thread is not the run's.

The completed item is the record of the same text and replaces what was shown,
also after a reconnect in the middle of it. Codex never completes a message that a
stop, a failure, or a lost connection cut off. Before such a turn ends, the message's
stored item gets the words that were shown (`LiveRunOutput.end`), in one write.

Inbound notifications follow the same no-resend rule. After the RPC client has
journaled a notification, the adapter serializes its normalized storage writes
on one inbound queue. A failed notification write increments the empty-thread
materialization generation before recovery, so a concurrent first turn cannot
cross that failed-evidence boundary. For a notification that identifies a
Task Monki thread or submitted turn, the adapter then performs one targeted
`thread/resume` snapshot reconciliation on that run; it never replays
`turn/start`. A terminal snapshot retries the idempotent final-artifact and
terminal-event materialization, while a live or uncertain snapshot leaves an
explicit recovery-required run. Notifications emitted for that same thread or
turn while its snapshot recovery is in flight remain serialized, but they do
not start a nested recovery loop; the resume response is the authoritative
recovery snapshot. Concurrent notifications for other runs retain their own
recovery path.

If that targeted path cannot durably leave the run terminal or
recovery-required, the adapter latches readiness failed, clears its live
attestations and deadlines, and stops the owning App Server through a one-way
supervisor fence. The fenced generation is not automatically restarted. Only
after the process boundary is closed does Task Monki best-effort record runtime
loss for every run and pending interaction owned by that server. Failures in
that loss sweep are diagnostic-only and do not recursively invoke notification
recovery; a new application/runtime supervisor must reconcile the durable
records later. Thus a dropped terminal write cannot leave a reusable provider
generation silently running behind a local `RUNNING` record.

A turn whose App Server ended gets one chance to be found. The next App Server
resumes the thread and adopts a running turn or finalizes an ended one. For every
other turn the adapter emits `TURN_LOST_EVENT`, and `AgentOrchestrator` ends the run
as failed with the reason. A turn that no new App Server looked for, because the
restarts are used up, stays `RECOVERY_REQUIRED` until the person presses Stop or the
app starts again.

Intentional shutdown uses the same serialized runtime-loss settlement before it
returns. On application startup, active runs and actionable interactions are
reconciled even when their owning server record already reached `EXITED`,
`FAILED`, or `LOST`; a terminal process record never makes active ownership
safe by itself.

Task Monki sets no Codex thread goal. Codex's goal extension starts a
turn of its own whenever a thread with an active goal goes idle, and a
`turn/start` sent meanwhile is steered into that turn: its own turn id never
starts. So every `thread/start` and `thread/resume`, follow-up or recovery,
turns `features.goals` off in the thread's config. Codex then neither offers
the model its goal tools nor continues a goal that the thread already has, so every
turn on a Task Monki thread is one Task Monki started. Recovery finalizes a run
whose turn ended from the resume snapshot, and adopts the thread's one running
turn as its run's.

## Verification

Use these before merging App Server or workflow changes:

```sh
npm run typecheck
npm test
npm run build
npm run check:codex-protocol
git diff --check
```
