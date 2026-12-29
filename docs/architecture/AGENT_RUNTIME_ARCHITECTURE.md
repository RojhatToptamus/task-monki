# Agent Runtime Architecture

Date: 2026-12-25

Status: Current architecture.

This document defines the shared agent runtime in Task Monki.
It records current ownership and runtime rules.

For current provider capabilities and recorded qualification evidence, read
`docs/architecture/PROVIDER_RUNTIME_COMPATIBILITY.md`.

## Purpose

Task Monki has one product workflow for each user action.
It does not copy a workflow for each provider.

Provider adapters translate the shared request into each native protocol.
They also report the provider features that Task Monki can use safely.

The architecture has three main owners:

- `TaskManagerService` owns product entry points and application shutdown.
- `AgentOrchestrator` owns the shared runtime lifecycle.
- Each provider adapter owns its protocol and local provider resources.

`SqliteAgentRuntimeStore` is the durable runtime store in the shared application database.
Domain stores remain authoritative for product state.

## Core rules

1. Use `AgentRuntimeRegistry` as the only provider registry.
2. Use one adapter for each native protocol family.
3. Register one ACP adapter instance for each ACP agent product.
4. Use `AgentOrchestrator` for shared session and turn behavior.
5. Store all provider sessions and runs through `SqliteAgentRuntimeStore`.
6. Keep Task and Design state in their domain owners.
7. Keep attachment bytes in the managed-file store and attachment records in SQLite.
8. Keep provider protocol mapping inside provider adapters.
9. Select workflows by effective capabilities, not provider names.
10. Never select another provider or model as a silent fallback.
11. Preserve uncertain delivery and never resend it automatically.
12. Treat provider output as telemetry, not verified local evidence.

## Ownership

| Value or lifecycle | Authoritative owner |
| --- | --- |
| Runtime registration | `AgentRuntimeRegistry` |
| Runtime and model selection | App settings or the owning Task or Design |
| Provider qualification | The selected adapter and its model projection |
| Shared session and turn lifecycle | `AgentOrchestrator` |
| Runtime sessions, runs, items, and interactions | `SqliteAgentRuntimeStore` |
| Provider process, stream, and protocol state | The selected adapter |
| Task workflow and Git evidence | `SqliteTaskStore` and Task services |
| Chats and their messages | `ChatService` and `SqliteTaskStore` |
| Design conversation and Ready state | Design services and `SqliteTaskStore` |
| Attachment bytes and managed paths | `ManagedFileStore` and the owning attachment store |
| Per-turn attachment selection | The runtime run record |
| Preview processes and routes | Previewhost, embedded by `ApplicationPreviewService` |
| Design source and candidate identity | `DesignSourceService` and `DesignUpdateCoordinator` |
| Process and screenshots of the browser, for Designs and for tasks | `AgentBrowserRuntime` |

Do not store the same mutable value in two owners.
Renderer state is a projection of these owners.

Every owner above runs in the host process, a utility process on the desktop. Provider processes are the
host's children, each started through the owned-process launcher, which stops
its process group if the host dies. Electron main runs no provider.

### A provider process per connection

An adapter runs its system connection in the runtime's own process and every
other connection in a process of its own (`ConnectionProcesses`,
`src/core/agent/connectionProcesses.ts`). A connection's process stops after five
idle minutes. At most `MAX_CONNECTION_PROCESSES` run per runtime: a connection
that needs another stops the one idle longest, and when none is idle the call is
refused with `TurnCapacityError`. The open conversation and composer focus warm
the task's process (`warmTask`) only in a free slot, so a warm-up stops no other
process.

## Runtime identity

Keep these identities separate:

1. Runtime ID identifies the installed agent and protocol adapter.
2. Model-provider ID identifies the upstream model provider.
3. Model ID identifies one model in that provider catalog.

For example, an OpenCode runtime can expose models from several model providers.
The runtime ID is still `opencode`.

A provider session keeps its runtime for its whole life.
A task can hold sessions of several runtimes. The task's runtime is the one that its
main chat is with now, and the person can choose another one for the next turn.
Side chats, the Preview's chat and a detached review can each use another runtime.

A connection is the account or key a session runs on, a fourth identity
beside these: a session records it, and the account's opaque hash, when it
starts, and keeps both to its end. None is the runtime's system connection, the
person's own login. A turn
names its connection in its settings (`connectionId`); one whose connection or
account is not its session's starts a new session, which gets the chat's story
(`docs/workflows/CHAT.md`). `ConnectionService` (`src/core/connections`) admits
each turn's connection before anything starts: a missing, expired or refused
one refuses the turn in fixed words, holds the chat's waiting messages, and nothing falls
back to another connection or to a key in the environment. A system
connection's turns are its runtime's to decide: the person signs it in outside
Task Monki. Each
connection's catalog says whether a turn can start on it (`state`, `startable`,
`unavailableReason`) from its own state, so a connected plan starts while the
person's own login is signed out. A turn is admitted until its run is recorded:
Disconnect closes admission at once and stops every turn on the connection,
admitted ones included. Each provider has one active source (
`provider_active_sources`, by owner): a chat's turn, a review or a refinement
that names no connection runs on it, and with none set on the
system connection; switching it applies from each chat's next turn, in a new
session, since a session keeps its connection. Each adapter resolves a
connection's launch (home, or a key borrowed from
main for one launch) through `connectionResolver`, and reports sign-in,
account, models and sign-out through its `connections`. An adapter throws
`AgentConnectionRefusedError` when its provider refuses a turn for the
connection's sign-in or key as it starts; a refusal after the turn started is
marked `connectionRefusal` (`SIGN_IN` or `KEY`) on a task turn's
`AGENT_RUN_FAILED` and `run.terminal` payloads, or on a runtime turn's
`TERMINAL` event. Either way the connection turns `expired`, or `error` with
`KEY_REFUSED`, the chat's waiting messages are held, and the run ends in the connection's
fixed words; a usage limit is no refusal. Each signed-in connection's account
is read again as the app starts, as its agent's executable changes, and as
Settings › Agents opens; a model list refused for the sign-in counts as a
refusal too. A turn's connection is resolved once, as it starts; the next turn resolves its own.

## Application composition

`src/core/app/AgentRuntimeComposition.ts` creates the built-in adapters.
`TaskManagerService` registers them in `AgentRuntimeRegistry`.
`ApplicationPersistence` supplies the shared SQLite-backed runtime and domain stores,
and the service creates one `AgentOrchestrator` over those stores.

The registry owns initialization, shutdown, lookup, catalogs, and readiness.
It does not own workflow prompts or domain state. Besides each runtime's
catalog, it keeps each connection's models from its last start, named by
connection and model, read when a sign-in ends or Settings › Agents opens
and never by starting a process to fill the picker.

## Shared turn boundary

The shared turn path has these stages:

1. The workflow selects an exact runtime, model, and settings.
2. The workflow builds its prompt and selected inputs.
3. `AgentOrchestrator` asks the adapter for an execution context.
4. The orchestrator stores the session, run, and queue entry.
5. The adapter creates or resumes its provider session.
6. The adapter sends the prompt with native attachment content.
7. The adapter maps native events into typed runtime observations.
8. The orchestrator settles delivery and terminal state.
9. The workflow projects the result into its domain state.
10. The orchestrator releases transient provider resources.

The durable run exists before provider delivery starts.
This order is required for idempotency and recovery.

Each provider adapter can implement these shared operations:

- build an execution context.
- create or attach a session.
- start a prepared turn.
- interrupt a turn, and end the program of a session that does not stop.
- emit normalized turn events.
- reconcile lost or uncertain work.
- release a session.
- stop its owned processes.

An adapter can also expose native optional operations.
Examples include a message during a turn (`steerTurn`), copies of a session
(`forkSession`), the agent's own commands (`listCommands`), session controls, and
subagents. The shared boundary does not pretend that every provider supports them:
without them a message waits for the turn's end, and a copy starts from the chat's
story.

## Workflow paths

### Normal Tasks

`TaskManagerService` owns Task actions and Task policy.
`AgentOrchestrator` owns the runtime session and turn.
The Task store owns worktree, Git, test, review, and delivery evidence.

Provider telemetry cannot mark local work as correct.
Task Monki must inspect local evidence before workflow state changes.

### Chats

`ChatService` keeps every message and decides when it goes out. `ChatTurns` turns a
message into a turn of `AgentOrchestrator.startTurn` or into a message for the
running turn (`steerRun`). `docs/workflows/CHAT.md` is the reference.

- A main chat uses the session role `PRIMARY`. Its runs have mode `IMPLEMENTATION`,
  then `FOLLOW_UP`, or `ANALYSIS` in a chat without a task.
- A side chat uses role `SIDE` and mode `SIDE_QUESTION`. The Preview's chat uses role
  and mode `PREVIEW`. Their runs are detached: they never change the workflow phase,
  `currentRunId`, `projection.agentRun`, attention, delivery, or in-flight state.
- A turn in the chat of a bot has mode `BOT`. Its words come from `BotTurns` in place of the chat's story, and its
  adapter opens the session without the agent's own rules and tools.
- A session keeps its standing rules (`AgentSessionRecord.standingRules`), which its
  adapter gives to the agent once.
- A step that the person refused is stored as `DECLINED`, also where its agent reports it
  as failed (`SqliteAgentRuntimeStore.upsertItem`). It never ran, so nothing shows it as
  work or as an error.
- `AgentOrchestrator` admits a turn while fewer agents work than the person allows. A
  turn that waits for the person takes no place. Side chats and the Preview's chat
  share two places of their own.

A detached chat reads a copy from `ReadOnlySnapshotService` (read-root kind
`WORKTREE_SNAPSHOT`): a detached Git worktree at the live `HEAD` with the staged,
unstaged and untracked changes applied (untracked files capped at 5 MiB each and
256 MiB in total), every file read-only. A copy is brought up to date before each
message, unless `HEAD` and the dirty fingerprint are unchanged. A task holds one copy
at a time: a message in another of its detached chats replaces it. A copy goes when
its chat is deleted, when the task is archived or deleted, and with the startup and
shutdown sweeps. Copies live under the worktree root in a per-profile directory, so
hosts sharing a root never remove each other's.

### Read-only workflows

Reviews and prompt refinement use one shared read-only turn path with a fresh session.
Side chats, the Preview's chat and chats without a task run as chat turns with
read-only settings. Each workflow still owns its prompt, parsing, budget, and
result state.

The projection offers them to every ready runtime that has a read-only policy
(`readOnlyTurns`), and to every model of it. Without one, a runtime takes no such
turn: it is no choice in a chat that changes no files, and Settings and the review
button say why. A chat whose own agent has none goes to the agent of new work, or else
to the first one that can (`agentInstead`, `ableSettings`). A review and a refinement
never change the runtime by themselves.
The prompt or the standing rules tell the agent not to modify files.
Each adapter applies its provider-native restriction when one is available.
Task Monki compares repository state before and after a review, a refinement and a
turn of a detached chat. A chat without a task has no such comparison: only its
turn's count of changed files shows a change.

Every read-only turn has the same two guards, also in a chat. An agent that leaves its
read-only mode during the turn loses its process, and the turn fails with that reason. An
agent whose sandbox lets it write in a folder does not read there.

If the repository changes, the turn fails.
Task Monki preserves the change as evidence.
It does not erase the provider change.

A provider policy is not an operating-system sandbox.
The repository comparison detects a change after it occurs; it does not confine the
provider process. The UI must describe this boundary correctly.

### Prompt refinement and the Preview agent

Prompt refinement uses fresh, transient sessions. Their runtime records remain
until terminal settlement and confirmed release. The Codex adapter also requests
native ephemeral threads for that purpose. ACP runtimes keep their existing
session behavior because their integrations have no verified equivalent flag.
Session close or unsubscribe does not promise provider history deletion.

The Preview agent is a chat, not a transient read-only turn (`PreviewAgent`). It
starts on the runtime and model selected in Settings and follows the person's choice
in the chat. Its `inspect_preview` and `propose_preview_configuration` tools are
served through the generic client-tool bridge. See
`docs/architecture/PREVIEW_RECIPE_GENERATION.md`.

### Design

`DesignUpdateCoordinator` owns the Design run and Ready lifecycle.
It uses `AgentOrchestrator` for provider sessions and turns.

The Design workflow supplies permanent instructions, app-owned skills,
selected references, the managed worktree, and one `inspect_design` grant.

Codex Designs keep worktree-scoped writes and approval policy `never`.
The packaged app's Internet access setting controls web search and Design
command network access. Live enables both, and the second reaches other programs
on this computer too. Off and Cached search keep Design commands offline. Each
queued update reads the current setting when it starts.
Executed runs retain the permissions they used. MCP access remains independent.
Changes save immediately, active turns keep their permissions, and Settings
shows pending external-tool changes until Codex becomes idle and applies them.
Saved Codex command allow rules can authorize matching commands outside the
sandbox, including network access. The Internet access setting does not remove
these existing authorizations.
Browser development keeps its separate offline boundary. Other runtimes use
their advertised approval-free write and network policies.

Task Monki owns source capture, candidate identity, Preview, and Ready cutover.
The visible last Ready result stays safe during later work.
A final source change cannot become Ready without browser verification.

Failed startup or candidate validation settles the update and advances queued
messages. Follow-up prompts include Task Monki's failure reason. If browser
cleanup fails, the current and queued messages instead need attention; no queued
message is delivered. An explicit retry must close the previous browser owner
before starting provider work. The canvas offers Retry update when the first
preview fails, and Reload for native page-load failures. Page-load errors remain
transient display state and do not rewrite the last verified Design revision.

Stop acknowledges the provider interrupt without waiting for candidate or browser
cleanup. It also aborts verification startup and restores the last Ready canvas.
Terminal settlement retains the Design lock until cleanup finishes; queued
messages cannot start before it releases the workspace. Stop remains available
while a provider session starts, before the Design turn has linked its run.

## Capability projection

`AgentRuntimeCapabilities` reports common runtime facts.
`AgentModel` reports model-specific input and workflow support.
`projectAgentExecutionSupport` produces the user-facing workflow result.

The projection uses these facts:

- runtime readiness.
- selected model availability.
- model input types.
- native execution policy.
- attachment transport.
- interruption support.
- required app-owned tool transport.
- provider-native capability mapping in the adapter.

The projection returns either support or a clear reason.
Read-only workflows do not use provider or model allowlists: the runtime's own
`readOnlyTurns` decides.
Runtime readiness, authentication, and required attachment input types still apply.

Do not add a capability field without a production consumer.
Do not duplicate optional adapter methods as descriptive flags.

## Runtime persistence

`SqliteAgentRuntimeStore` stores the provider-neutral runtime record.
It stores:

- provider server instances.
- sessions and access epochs.
- runs and delivery state.
- scheduler entries.
- items and interactions.
- plans, usage, settings, and subagent observations.
- bounded artifacts and telemetry references.
- owner-scoped events.

The runtime record does not own Task or Design domain state.
Task projections can derive their provider view from the runtime store.

A turn's streamed words leave the adapter as `run.output` events once they
pass its credential redaction, carry included: a run's first words after a
quiet interval at once, the rest within 50 ms together (`LiveRunOutput`,
`src/core/agent/runOutput.ts`). They are live telemetry. A client gets the agent's words (`MESSAGE`) and a
running command's output (`COMMAND`); who reads a shared task from
another computer gets the words alone.

`LiveRunOutput` is one for each host, on its event bus. It alone holds what a message or a
command wrote until the stored item says it, within the limits of `src/shared/liveWords.ts`:
the newest 256 KiB of a run, and of a command the newest 6,000 characters. Each event says at
which character of the item it begins (`from`). A read of a task gives the same words so far
(`TaskDetailPage.liveOutput`), so a page that opens in the middle of a turn, a second client and
one that lost its connection all show them from the beginning. The page joins a read and the
events by position (`withWords`), in whatever order they come. Words of a runner come
without a position and follow what is held.

The run's
output artifact, which runtime turns read after the turn, is written apart from
them: an ACP run appends the same redacted text in batches, and a Codex runtime
turn writes its completed message. Codex keeps no part
(`docs/APP_SERVER_ARCHITECTURE.md`).

The words of an ACP agent are stored as items when its turn ends. The item keeps when
they began and ended (`providerStartedAt`, `providerCompletedAt`), and the live words
carry the same start (`begunAt`), so a page shows them where they were said among the
turn's steps. Live words without a start stand last.

### Usage limits

`usageWindows` of an adapter gives the time windows in which a connection's account can use only
so much, as the agent reported them last. It asks nothing and starts nothing. The values stay in
memory, and `getConnectionCatalog` carries them. The page reads that again when a turn starts
or ends. An adapter whose agent reports nothing has no `usageWindows` values, and the
screens show nothing. Task Monki never reads an agent's stored sign-in for this.

When a limit stops a turn and the agent names its end, the adapter adds it to the turn's
reason (`withLimitEnd`), and `turnFailure` reads it.

### Session record

A session record includes its exact owner, immutable runtime ID,
provider identity, execution context, settings, generation, and access epoch.
It also includes lifecycle and recovery state.

The access epoch holds what the session may reach: its folder, roots, permissions and
tools. These never change after the first delivery. It also names the model. A chat goes on
in the same session with another model of its agent, and the store then writes the epoch
again with that model, under the same number.

Task-only projection details stay in the optional Task context.
Read-only sessions can retain different path spellings for the same filesystem
location in their Task context and execution context. Validation resolves
existing parent directories when a historical worktree is missing. It preserves
the stored paths and access epoch. Write sessions require exact path matching.

### Run record

A run record includes its exact scope, purpose, generation key,
delivery phase, provider turn identity, and terminal state.
It also contains the ordered attachment selection and path-free delivery evidence.

A run records what it was billed to as it starts: its connection, kind,
plan and account hash then, never the account's name, which outlive a later
sign-out. A
refinement's answer carries its run's billing too.

Read-only runs keep repository integrity evidence. A side chat's run has it from the moment
before its agent gets the words, so a start that failed earlier has none and keeps its reason.
Design runs keep exact app-owned tool grants.
Task runs can keep bounded Task projection details.

The run record does not store attachment paths or bytes.

### Interaction record

An adapter records a provider's approval request or question through the
Task runtime access, whatever its runtime. The record puts the run and session
in `AWAITING_APPROVAL` or `AWAITING_USER_INPUT`. A request the person can
answer also records `AGENT_INTERACTION_REQUESTED` as the task's own event, in
the same transaction: the task's projection, its card and the Inbox show the
wait until the request resolves. A request with no answer for the person (an
unregistered dynamic tool, a malformed or secret question) leaves the task as
it was; Codex answers one at once. The adapter records the turn's
resumption once no request of the run remains.

### Bounds

The runtime store applies fixed limits to sessions, runs, queue entries,
typed records, artifacts, telemetry, server instances, and events.
Protocol journals have their own byte and record limits.

Adapters also bound in-memory streaming buffers and provider payloads.
They release buffers after completion, loss, cancellation, or shutdown.

## Delivery and recovery

Delivery has explicit states:

- `NOT_SENT`.
- `SENDING`.
- `ACKNOWLEDGED`.
- `AMBIGUOUS`.
- `NOT_DELIVERED`.
- `TERMINAL`.

An acknowledged prompt can continue through normal reconciliation.
An ambiguous prompt must not be sent again automatically.
The user must choose how to recover uncertain work.

Every provider event must match the current server generation and run identity.
Late events from a replaced process cannot update current state.

Process loss stops new delivery through the lost generation.
It marks active work for recovery and stales pending interactions.
Once no program can find a chat's turn again, its adapter emits `TURN_LOST_EVENT`, and
`AgentOrchestrator` ends the run as failed with the reason. The chat holds what
waits, and the next message goes on.
It also discards volatile buffers owned by that generation.
Durable protocol references and local evidence remain.

Cancellation stops admission first.
It then asks the adapter to interrupt native work.
An uncertain cancellation uses reconciliation, not resend.
A Stop that reaches a turn that already ended returns with no error.

## Attachment contract

`SqliteTaskAttachmentStore` owns attachment records and their lifecycle.
`ManagedFileStore` owns the immutable bytes, integrity checks, and cleanup.

Each runtime run stores the exact ordered attachment selection before delivery.
The selection includes IDs, media types, sizes, and hashes.
It contains no local path.

The adapter receives verified `AgentTurnAttachment` values.
It sends a picture as a native image where the model takes one, and names each file with its path.
A session can also read the folder with the files of its task, and no other of them.
`docs/architecture/ATTACHMENT_LIFECYCLE.md` says how each agent gets that grant.
Old Design references do not enter a later turn automatically.

Submission evidence records the native transport and provider correlation.
It does not copy the attachment bytes.

Draft and staged files have bounded cleanup.
Adopted bytes remain while a domain record references them.
Deletion removes unreferenced bytes through the attachment store owner.

Task Monki cannot revoke bytes after a provider receives them.
The product must not claim remote deletion or provider forgetting.

## App-owned client tools

Task Monki gives four kinds of runs app-owned tools (`ClientToolSets`):

- Design runs get `inspect_design` (`DesignClientToolContract`).
- Preview runs get `inspect_preview` and `propose_preview_configuration`
  (`PreviewClientToolContract`).
- Runs of a main chat get `list_chats`, `read_chat`, `ask_chat`, `write_to_chat` and
  `reply_to_chat` (`ChatToolContract`), unless the person turned them off.
- Runs in the chat of a bot get the tools of the bots (`BotToolContract`).

Each contract owns its tool names, input schemas, and bounded results.
A result holds text and at most five pictures, with one limit in bytes for all of them.
`ClientToolBridge` owns run grants and dispatch for every set.
A run is granted only its own mode's set.

Provider transport stays local to the adapter:

- Codex uses its native dynamic-tool protocol.
- ACP sessions use one packaged local stdio MCP bridge through ACP setup.

The bridge server's environment variables start with `TASK_MONKI_CLIENT_TOOL_`;
their values are credentials and are redacted from protocol journals.

The bridge contains no browser or Preview implementation.
It forwards an authorized request to the owning handler: the Design browser
owner, `PreviewAgent`, `ChatLinks`, or `BotService`.

Each tool call must match the active run, provider session,
provider tool identity, and short-lived grant.
Its handler gets the call's own id with it: Codex's `callId`, Claude Code's
`claudecode/toolUseId`, or one that the MCP bridge makes from its process and
the request. A handler that changes something uses it to do a call once.

Tool text and image results are bounded.
Screenshot files are temporary.
They never become attachments, assets, revisions, or Preview records.
Cleanup removes scratch files, sockets, profiles, and browser processes.

## Provider-local behavior

Provider adapters keep these differences local:

- launch contract and environment.
- authentication and model discovery.
- native session create, resume, load, fork, and close.
- how a session takes its standing rules, and whether a message joins a turn.
- prompt and attachment encoding.
- permission and read-only policy mapping.
- stream framing, ordering, redaction, and buffering.
- cancellation and provider-loss recovery.
- native interaction replies.
- native session controls and telemetry.
- `inspect_design` transport.

Do not share stream buffering only because two adapters use similar limits.
Share it only when ordering, redaction, failure, and cleanup are identical.

Exact provider behavior belongs in
`docs/architecture/PROVIDER_RUNTIME_COMPATIBILITY.md`.

## Executable discovery

Each runtime finds its provider CLI itself: Codex from settings,
`TASK_MONKI_CODEX_BIN`, PATH, the Codex app bundle, editor extensions and its download;
an ACP profile from settings, its own environment variable (such as
`TASK_MONKI_OPENCODE_BIN`) and its candidate names on PATH; Settings ›
Tools from its path setting, its environment variable and PATH. An executable
named in settings or the environment is the only one a runtime discovers and
probes: none it could find runs, for diagnostics or otherwise, and a
named one that is missing or incompatible fails instead of falling back. A
provider-inert profile (a
deterministic development seed) runs no provider CLI at all: its tool check
reports Codex with the profile's reason instead of running it.

The desktop app puts the folders CLIs usually live in ahead of the PATH it was
given, since an app opened from Finder or the Dock gets launchd's minimal one:
on macOS the user's own (`~/.local/bin`, `~/.opencode/bin`, nvm's), then the
system's common folders. The user's are those of the `HOME` the app was given, as every
program it runs sees it, never the account's home from Electron. The command of a
worktree's setup alone gets the PATH of the person's login shell (`loginShellPath`).

### Downloads

The app ships no coding agent. `ProgramDownloads` (`src/core/programs`) gets
Codex, the Claude Agent SDK, Claude Code, Grok, OpenCode, Antigravity and Design's
browser from their makers' addresses when a person asks for what needs them. The order
is the same for the own login, a plan and a key: a named path, then the person's
own program where it is new enough, then the download. The oldest Grok,
OpenCode and Antigravity that run are the ones in the list. The Claude adapter ships with the app
as one file.

- `programs.json` lists the address, hash and sizes of each program for each
  system. `npm run generate:programs` writes it: Codex and Claude have the version
  in `package-lock.json`, the others the newest that their maker has that day. The Node and
  the native library of a person's own server are in it too (`OWN_SERVER.md`).
  `npm run check:programs` names each one that is behind, and a release brings
  them up to date (`docs/RELEASING.md`). The app never asks a maker for its latest
  version.
- A download uses HTTPS and follows no redirect. It stops above the listed size.
  Nothing is unpacked before the whole file has the listed hash.
- `<profile>/programs/<name>/<version>` appears by a rename once its files are
  unpacked. A folder that exists is complete.
- Cancel and quit keep the partial file, and the next download goes on from it.
- A click on a sign-in, a saved key or Download starts a download. An agent that
  was connected gets a new version at the app's start without a click. A turn on
  it waits for the download, before it takes the runtime's lock, and starts after
  it.
- `listProgramDownloads` and `download.updated` say what each agent, by its
  runtime id, and Design still download. An agent's row, New design and the rail
  show it. The same row stands in Settings › Agents, in first launch, and in the
  dialog that New task and a task open for an agent that cannot run.

If a company proxy blocks a download, install the agent as its maker says (for
Claude, `@agentclientprotocol/claude-agent-acp` from npm) and choose its
executable under Options in Settings › Agents.

On Linux, Codex's sandbox is tried once before the first turn that needs it. If
it does not start, the turn is refused and the agent's row says how to allow it.

An agent's ways to connect are one list in its descriptor. A way that leaves the
list is no longer shown, and a turn on it is refused, the own login included.
Linux offers no Anthropic key: the scrub that keeps the key from the agent's
commands also makes `package.json` and lock files read-only there.

### Programs the app starts

The app starts no Node.js and no npm from the PATH. Its launcher, the Claude
adapter, the client tools' MCP server and Preview's host run on the app's own
binary. Every other program, and what happens without it:

- Git: first launch holds Finish setup until one runs. The Git row and Settings ›
  Tools open Apple's installer on macOS and look again until Git is there. On
  Windows and Linux they link to git-scm.com, with the package manager's command
  on Linux. `/usr/bin/git` without Apple's tools only opens their installer, so
  it is not run.
- An agent, or Design's browser: its download.
- `bubblewrap` on Linux: the sandbox check above. A run of Claude that only reads also
  needs `socat`, and runs no commands without both.
- `gh`: optional. A GitHub token can be pasted in Settings › Projects.
- Docker, and a project's own tools such as npm: only a preview whose
  configuration names them. The preview fails with the program and its step.
- Editors and terminals: offered only where they are found.
- `tar`, `ps`, `open` and the like come with the operating system.

## Agent environment

An agent gets none of the person's Git host credentials. Every provider
process, on every runtime and host, starts with `agentProcessEnvironment`
(`src/core/git/gitHostCredentials.ts`), which the launch path applies.

- `GIT_CONFIG_COUNT` entries add `credential.helper=` and `http.extraHeader=`
  after any already set. The first clears every helper the system, the user or
  a repository names. The second clears extra HTTP headers named for every
  address.
- `GIT_TERMINAL_PROMPT=0`, and `GIT_ASKPASS` and `SSH_ASKPASS` are empty, so a
  missing credential fails at once.
- `GIT_SSH_COMMAND` runs ssh with no configuration file, no key and
  `BatchMode=yes`.
- `GH_CONFIG_DIR` and `GLAB_CONFIG_DIR` name
  `agent-git-host` in the app profile. The host makes it again, empty and not
  writable, at each start.
- `GH_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GITLAB_ACCESS_TOKEN` hold a placeholder no host
  takes. gh and glab read them before the system's keychain, which they
  otherwise ask even when their folder names no account.
- The provider allowlist leaves out the person's own `GH_TOKEN`, `GITHUB_TOKEN`
  and `SSH_AUTH_SOCK`.

Codex turns carry all of these in `shell_environment_policy.set`
(`docs/APP_SERVER_ARCHITECTURE.md`). Task Monki's own Git commands do not use
this environment. MCP servers
Codex starts from the person's own configuration get Codex's environment for
them, without these entries.

So agents cannot fetch private Git dependencies over ssh or with the person's
stored credentials.

This is a limit, not a sandbox: the agent runs as the person,
with their `HOME`. The agent can still reach the person's credentials if:

- it unsets these variables, or reads `~/.ssh`, a plain-text gh sign-in or the
  system's keychain itself, as `gh auth token --secure-storage` does;
- the person stored a token in plain text that Git reads without a helper:
  `~/.netrc`, a token inside a `url.<base>.insteadOf` rewrite, or an
  `http.<url>.extraHeader` named for one address, which outranks the reset;
- a shell start-up file, such as `~/.zshenv` or `~/.zprofile`, exports a
  token such as `GH_TOKEN` after the agent's environment is set.

## Task Monki's own Git host access

Task Monki itself gets a Git host credential only by borrowing it for one
operation on one repository from a `GitHostLender` (`src/core/githost`). Only a
loan opens a credential scope (`withGitHostLoan`, the one importer of
`gitHostScope.ts`, which `check:architecture` holds). Outside a loan, every Git
command Task Monki runs, on every host, clears every credential helper and asks
no prompt, so it has no credential at all. In a loan, Git takes the token from
descriptor 3, for the loan's own addresses alone, and `GitHubApi` sends it as a
bearer header to GitHub's API alone.

Only `fetch`, `push` and `ls-remote` get the token's descriptor and helper.
Commits and merges never do, even during a loan, so the repository's hooks they
run see neither. An agent runs as the person, so it can write
the repository's, the person's and the system's Git configuration. A command
that holds a loan therefore overrides them through its environment, which Git
reads last (`loanConnection` in `gitHostCredentials.ts`), and runs in the C
locale:

- No program a configuration names runs while the descriptor may still hold
  the token, since an address rewritten to a public repository never asks for
  it: no repository hook or file-system monitor, no command listing an
  alternate object store's refs (`core.alternateRefsCommand`), no signed push,
  and no submodule, garbage collection, maintenance or bundle download.
  GitHub and GitLab deliveries hold a loan, so they never run the
  repository's `pre-push` hook, and a change that holds
  Git LFS files is refused with words that ask the person to push it.
- No transport but the loan's own scheme runs (`GIT_ALLOW_PROTOCOL`), so no
  `ext::` address or remote helper a configuration names starts.
- For each loan address: certificates are verified, `GIT_SSL_NO_VERIFY` is
  dropped, the proxy is only the one Task Monki's own environment names
  (`https_proxy`, `all_proxy`), and host resolution is only its own
  environment's. A proxy set only in a Git configuration file is not used for
  GitHub or GitLab. A certificate authority a configuration names cannot be cleared this
  way, but with no proxy or resolution of its own no other server can present it.
- The one credential helper hands over the token only when Git asks for exactly
  one of the loan's addresses with no user name, so an address a configuration
  rewrites (`url.<base>.insteadOf`) gets nothing.

A call that reads goes ahead without a loan when main lends nothing, offline
too; creating a task borrows only for an issue, and recovering a worktree never.
What a bot does borrows as the same press of the person (`botWork`).

Electron main holds the person's links to github.com and gitlab.com
(`src/electron/gitHostLinks.ts`), and each host's adapter tells it whose a token
is and what a loan of it carries (`gitHubAccount.ts`, `gitLabAccount.ts`).

- **A pasted access token**, on both hosts (`GitHostTokenLink`): kept as
  `safeStorage` ciphertext in a file of the link's own, refused where the vault
  has no OS keychain. The page hands it to main through the desktop's own bridge,
  never a host operation, as keys go. Main checks it once. GitLab takes a
  personal, group or project token, active and with the `api` and
  `write_repository` scopes (`GET /user` and `GET /personal_access_tokens/self`;
  where GitLab does not describe the token, the account check stands alone).
  GitHub takes a classic token with the `repo` scope or a fine-grained one
  (`GET /user`); GitHub lists no permissions for a fine-grained token, so what it
  lacks shows at its first use.
- **GitHub CLI's sign-in**, on GitHub while no token is pasted (`GitHubLink`):
  main runs `gh auth token --hostname github.com` for each operation, with that
  fixed argument list and from the app's own data folder, never a repository. The
  token stays in memory for that operation and is never written or logged. GitHub
  is asked once per token whose it is.

Self-managed GitLab and GitHub Enterprise are not supported: remotes name
gitlab.com and github.com alone. A development build reaches a stand-in named by
`TASK_MONKI_<HOST>_URL` and `TASK_MONKI_<HOST>_API_URL`.

The desktop host's `DesktopGitHostLender` asks main by a typed message
(`git-host-lend`, naming the host) for each call that reaches a Git host
(`desktopGitHostAccess`, by `GIT_HOST_STEPS`), and recovery reads an interrupted
delivery with the access a refresh borrows. Main answers the token, the addresses
`https://<host>/<path>` and its `.git` form, and the person's login. Each host's adapter checks the token's form and names the user name Git sends with it
(`x-access-token` on GitHub, `oauth2` on GitLab). When the host refuses a lent
token (an API's 401, or Git's failed authentication), the loan's lender hears it
when the loan ends, though the call handled the refusal itself: the link expires
once the host does not say whose the token is (GitLab also answers 401 to an
account that may not do a step). Disconnect deletes a pasted token here: later loans
are refused, and a loan under way finishes with its token, which only the host
can end sooner.

Every commit Task Monki makes in a task's worktree names the person their own Git
names for that repository (`src/core/git/commitIdentity.ts`). Where Git has no
name or email, it names what the person gave Task Monki (`commitIdentity` in app
settings), and with neither the step is refused with `COMMIT_IDENTITY_REQUIRED`,
so the page asks. Git never guesses a name from the computer's. A commit borrows
nothing. A GitHub or GitLab push,
fetch or listing goes to the repository's https address, the loan's first,
even where the checkout's remote is SSH.

## Security boundary

Keep these controls:

- Electron context isolation, renderer sandboxing, and typed IPC.
- path rejection for renderer and provider input.
- attachment admission, hashes, ownership, and no-follow checks.
- credential redaction before durable protocol storage.
- minimal provider child environments, with no Git host credential.
- server-generation fences and late-event rejection.
- no-resend recovery for uncertain delivery.
- worktree ownership and local Git verification.
- isolated Preview origins and navigation restrictions.
- exact Design candidate identity.
- short-lived app-owned tool grants.
- bounded processes, listeners, files, journals, and buffers.

Do not require each provider to copy the Codex sandbox.
Do not confuse provider-native permission rules with OS confinement.
Grant the folder of one task, to read. Never grant the folder above it, which holds the files of every task.
Do not use provider history deletion as a workflow requirement.

The user selects a local coding agent and a model.
That agent can receive the prompt and selected files.
Task Monki protects local ownership and delivery boundaries.
It does not control provider retention after delivery.

## Shutdown and cleanup

Application shutdown follows this order:

1. Stop new runtime and workflow admission.
2. Drain admitted Task, control, and runtime operations.
3. Stop the Design coordinator.
4. Stop the shared agent orchestrator.
5. Revoke Design tool grants and stop the bridge.
6. Drain post-run evidence work.
7. Stop Preview processes.
8. Remove the provider event listener.
9. Close the runtime and Task stores.

Cleanup is best effort.
One failure must not prevent later owners from closing.
Shutdown reports the first cleanup failure after all owners run.

Adapters stop their supervisors, streams, MCP children, timers,
subscriptions, and session resources.
Design cleanup also stops browser and Preview resources.

## Adding a provider

A new provider needs:

1. One adapter or one explicit ACP profile.
2. A stable runtime ID and launch contract.
3. Readiness and model discovery.
4. Native session and turn mapping.
5. Permission and cancellation mapping.
6. Recovery and generation fencing.
7. Bounded protocol and stream handling.
8. Capability projection with clear unsupported reasons.
9. Packaging and owned-process verification.

Add only the workflows that pass real qualification.
Do not add a workflow-specific adapter.
Do not add a compatibility registry for untested providers.

## Required verification

Changes to the shared runtime need focused tests for the changed owner.
They also need the relevant broader workflow tests.

Keep strong coverage for exact selection, no silent fallback,
native attachments, cancellation, uncertain delivery, and late events.
Also cover process loss, restart, read-only comparison, cleanup, and bounds.

Design tests must protect tool grants, screenshot cleanup,
candidate identity, browser verification, and Ready safety.
Preview tests must protect YAML parsing and schema validation.
Process tests must protect known Windows path and shutdown behavior.

Use real packaged-provider checks for enabled combinations.
Mock tests alone cannot qualify a provider or model.

The standard repository checks are:

```sh
npm run typecheck
npm run check:architecture
npm run test:agent-workflow
npm test
npm run test:renderer:dom
npm run build
npm run check:codex-protocol
npm run dist:dir
npm run verify:packaged-runtime
npm run verify:packaged-owned-process
npm run smoke:providers
git diff --check
```

Run provider scenarios with each installed packaged runtime and a selected live
model. Record the tested version and model as evidence. Do not turn that record
into a runtime-version allowlist.

## Related documents

- `docs/architecture/PROVIDER_RUNTIME_COMPATIBILITY.md`
- `docs/architecture/CRASH_RECOVERY.md`
- `docs/APP_SERVER_ARCHITECTURE.md`
- `docs/architecture/CODEX_PROTOCOL_AND_COUPLING_NOTES.md`
- `docs/workflows/AGENT_REVIEW_WORKFLOW_LIFECYCLE.md`
- `docs/PROVIDER_SMOKE_TESTING.md`
