# ACP runtime family

This directory implements Task Monki's registered Agent Client Protocol (ACP)
compatibility runtime family. ACP is the transport and capability-negotiation
boundary; each agent has a first-class durable runtime identity with its own
descriptor, launch command, credential contract, native session modes,
configuration selectors, models, and extension telemetry. That identity does
not imply a full native product integration: these adapters expose what stable
ACP and explicitly profile-gated extensions can prove.

## Protocol boundary

- Stable ACP wire protocol: `1`.
- Pinned schema artifact used for the typed wire subset: `v1.19.0`.
- Transport: newline-delimited JSON-RPC 2.0 over stdio.
- Client capabilities: `fs.readTextFile=false`, `fs.writeTextFile=false`,
  `terminal=false`, and `session.configOptions.boolean={}`. The last capability
  lets conforming agents expose stable boolean session options without enabling
  any Task Monki filesystem or terminal tools.
- Task Monki never executes an ACP agent's requested filesystem or terminal
  command. Unsupported client requests receive JSON-RPC `-32601`.
- Every inbound and outbound message is appended before it is acted on or
  written. Outbound messages are synced before delivery; inbound stream input
  uses bounded byte/time sync batches, and durable Task Monki record
  publication flushes its referenced journal entries first. Messages,
  per-server journal retention, and diagnostic tails are bounded; known
  credentials, authorization headers, named environment/header values, URL
  userinfo, and credential-shaped stderr values are structurally redacted at
  the durable journal boundary. Free-form session stream fields are replaced by
  a structural marker in the journal, while malformed frames expose only a
  generic marker to diagnostics rather than provider-controlled bytes.

The official `@agentclientprotocol/sdk` is ESM-only while Task Monki's main
process is currently CommonJS. `AcpProtocol.ts` and `AcpRpcClient.ts` therefore
implement a focused typed client against the stable public schema rather than
using an unsafe module shim or adding provider model SDKs. This choice should
be revisited if the main process moves to ESM. Wire compatibility is determined
by `initialize.protocolVersion`; optional behavior is enabled only from the
negotiated capabilities, never from a CLI name or guessed version.

Models and reasoning efforts come only from the schema's session configuration
options. Task Monki ignores the `models` field and the model metadata that an
agent sends beside them. Modes come from the session's `modes`, or from its one
`category=mode` option where an agent reports only that, as OpenCode does; that
option then sets them too.

## Provider profiles

| Runtime ID | Native launch form | Non-mutating discovery proof | Default model provider | Child environment contract |
| --- | --- | --- | --- | --- |
| `opencode` | `opencode acp` | `opencode acp --help` names the ACP server | each model names its own | `task-monki/opencode-environment@v2` |
| `grok-acp` | `grok --no-auto-update --permission-mode default agent stdio` | the matching process-scoped `agent stdio --help` command identifies Grok's stdio agent | `xai` | `task-monki/grok-acp-environment@v1` |
| `antigravity-acp` | `agy acp --cli_dir_name task-monki` | `agy acp --help` names the ACP server and the settings folder | `google` | `task-monki/antigravity-acp-environment@v1` |
| `claude-agent-acp` | `claude-agent-acp`, or the bundled adapter through its loader | bridge-specific `--cli --help` delegation identifies the Claude bridge; the bundled one is not probed | `anthropic` | `task-monki/claude-agent-acp-environment@v3` |

Task Monki does not run `npx`, self-update providers, or silently fall back to
another runtime. It downloads the agents' programs on request
(`docs/architecture/AGENT_RUNTIME_ARCHITECTURE.md`, Downloads). Each profile owns a versioned, exact environment-variable contract for
its credentials and supported cloud configuration. Authentication itself
remains provider-owned. The profile also owns its `TASK_MONKI_*_ACP_BIN`
executable-override key, so adding a runtime does not require a second central
runtime-to-environment mapping. The version in `programs.json` is the oldest that
runs: an older executable starts nothing, and its words name the step: download
the agent, or choose another executable. A newer one is never refused for its
version. Where one of the person's own speaks another protocol as it starts,
the download runs in its place until the runtime is checked again
(`replaceOwnExecutable`). Catalog discovery, preflight, and execution
resolution first probe and cache the installed executable. The long-lived ACP
child starts lazily when the first session is created or attached, or when its
models are requested. A persisted per-runtime executable override is
passed through the same resolver. Every candidate, including an explicit
override, must pass both its version command and its profile-owned launch-
contract probe. Probe output is bounded and checked across both stdout and
stderr. A successful `--version` response proves only that an executable ran;
it never proves ACP support or provider identity. Stable ACP wire compatibility
is still negotiated later by the live `initialize` exchange.

Environment contracts are exact key allowlists, never prefix or wildcard
rules. The shared provider-key groups and sensitive-key classifications live in
`../ProviderEnvironmentPolicy.ts`; each profile composes the exact keys it
needs in `AcpRuntimeProfiles.ts`. Provider children also receive only the small
portable base environment from `../../process/ProcessSupervisor.ts`. Sensitive
values from the same contract are redacted from diagnostics, and executable
override variables are resolver inputs rather than child environment entries.

This distinction prevents an unrelated executable from being treated as an ACP
agent. Changing a saved executable invalidates discovery and safely restarts an idle runtime; an active
or recovery-ambiguous prompt is never terminated to apply a settings change.

## Connections

A Claude plan (`claude-plan`) or Anthropic key (`anthropic-key`) connection runs
its sessions in a process of its own, never in the system connection's. The
adapter's lane pool (`ConnectionProcesses`, `src/core/agent/connectionProcesses.ts`)
keeps one lane per connection; the system connection is the runtime's own
process. A session routes by
`effectiveConnectionId(runtimeId, session.connectionId)`, which the session
keeps to its end; a turn that names another connection is refused, since it
starts a new session. The composition passes `connectionResolver`, which gives
each launch the connection's folder and, for a key, a `readKey` read again for
every start.

Each profile with connections declares its launch contract
(`AcpConnectionLaunchContract` in `AcpRuntimeProfiles.ts`): the variable that
holds the connection's folder, the variable its key enters by, what a key's
process gets beside the key, how a plan signs in, and the CLI commands that read
the account and sign a plan out. `acpConnectionLaunch` and the adapter's
connection support read the contract and assume no provider. Claude Code's
session pins stay behind the contract's `claudeCode` field.

Grok's contract uses the folder as both `GROK_HOME`, where Grok Build keeps its
sign-in (`auth.json`), and `HOME`, where it would read the MCP servers of the
person's other tools. A plan signs in in the
browser: `grok login` prints an address on stderr, opens no port and ends with 0
once the person signed in there. It ignores `BROWSER`, so `NO_OPEN_BROWSER` keeps it
from opening the address beside Task Monki. The account is the first line of
`grok models`, which ends with 0 signed out too. An added xAI key is checked with xAI's model list
(`checkKeyByModelList`): a 401 or 403 refuses it, and any other failure leaves
its first turn to prove it.

The environment contract `task-monki/claude-agent-acp-environment@v3`:

- The system connection keeps the host allowlist above, unpinned.
- A connection's process gets only the base environment, proxy and user-config
  roots from the host, then `CLAUDE_CONFIG_DIR` set to its folder (`HOME`
  stays the host's, so macOS keeps a plan's sign-in in the Keychain under that
  folder). A key connection also gets exactly its key as `ANTHROPIC_API_KEY`,
  with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, so Claude Code strips the key
  from the agent's commands, hooks and MCP servers. The key is a sensitive value
  of that launch: diagnostics and the protocol journal redact it.
- A connection's sessions pin, in Claude Code's flag and policy settings tiers
  (`_meta.claudeCode.options`), Anthropic's
  endpoint, every provider switch off, an empty `apiKeyHelper`, the
  connection's `forceLoginMethod`, and empty token variables, so a repository's
  `.claude/settings.json` cannot move the sign-in or the bill.

Sign-in, account reading and sign-out are `connections` on the adapter. A
sign-in starts the connection's adapter with `_meta["terminal-auth"]` in its
client capabilities (`ACP_TERMINAL_AUTH_CLIENT_CAPABILITIES`; ACP terminals stay
off), takes `claude-ai-login`'s CLI arguments from `--cli` on, and runs them
through Task Monki's own launch over plain pipes, with `BROWSER` set so Claude
Code opens nothing itself. It says the printed address (`BROWSER`), then the
paste prompt (`PASTE_CODE`), writes a pasted code only to that process, says a
code Claude Code refuses as `rejected`, and ends after ten minutes or on
Cancel. The account comes from `auth status --json`; its hash is SHA-256 of the
email. The system connection's account is read the same way, with the
person's own environment and Claude folder, and counts whatever pays there (a
plan, a key in their environment, a cloud provider). A connection's models come
from its own process, kept until it signs in or out or stops.
`refreshConnection` restarts a connection's processes after its key was
replaced: an idle one at once, a busy one once its turns end, and until then a
new turn on the old process is refused with `TurnCapacityError`.

A turn that ends in ACP's `authRequired` error ("Authentication required",
-32000), which claude-agent-acp gives for Claude Code's `authentication_failed`,
an expired or revoked sign-in, or a signed-out result, carries
`connectionRefusal`: `KEY` for a key connection, `SIGN_IN` for any other. Grok
answers `session/new`, `session/resume` or `session/load` with it: that turn does
not start, and the adapter throws `AgentConnectionRefusedError`. A task turn
carries it on its `AGENT_RUN_FAILED` event and `run.terminal` payload, a runtime
turn on its `TERMINAL` event. A usage limit, a rate limit, a billing hold or an
outage is an internal error and carries none. A process that started signed out
starts again after the sign-in.

Where the composition passes `bundled`, the adapter shipped with the app runs
when no executable is named, never one found on PATH: the app's binary runs
`claude-agent-acp-loader.mjs` with `ELECTRON_RUN_AS_NODE=1`, and the loader
removes the variable and itself from the process before it loads the adapter.
`scripts/build-claude-adapter.mjs` bundles the adapter and its open source
packages into one file. The Agent SDK is a download, and the loader leads the
adapter's import to it. Every connection runs the Claude Code that
`CLAUDE_CODE_EXECUTABLE` names: the person's own on PATH, where it is
`OLDEST_CLAUDE_CODE_VERSION` or newer, else the downloaded one. On Windows the
person's own is its installer's `claude.exe` or npm's `claude.cmd`.

The deterministic ACP runtime stands in for all of this: with `terminal-auth`
declared it offers the same sign-in method, its `--cli auth login` prints an
address and a paste prompt and takes `DETERMINISTIC_SIGN_IN_CODE`, and its
`auth status --json` reports the stand-in account.

## Readiness and setup diagnostics

Executable discovery, live protocol initialization, provider authentication,
account compatibility, and model access are separate checks:

- `NOT_INSTALLED` means no candidate executable could be launched.
- `INCOMPATIBLE` means an executable was found but failed its provider-specific
  launch contract or live ACP negotiation.
- `DISCOVERED` means the launch contract is present. It is startable, but a
  provider session has not yet proved account and model access.
- `READY` means a provider session was created or resumed successfully.
- `AUTHENTICATION_REQUIRED` and `ACCOUNT_UNSUPPORTED` distinguish a missing
  provider sign-in from a signed-in account path the runtime cannot use.
- `FAILED` and `DEGRADED` retain bounded, redacted diagnostics and an explicit
  next action instead of collapsing every failure into “not installed.”

The Provider inspector shows readiness checks, stable diagnostic codes, the
selected executable and launch form, and rejected discovery probes. Runtime
readiness is separate from run recovery: `RECOVERY_REQUIRED` means a submitted
mutation has an ambiguous outcome and must never be automatically replayed.

## Native capability preservation

ACP session modes, configuration selectors, and model values required for
operation retain their exact provider IDs. Persisted native-state views are
schema-selected, bounded, and credential-redacted; sensitive config selectors
and opaque `_meta` fields are never copied into those surfaces.
Structurally complete, credential-redacted wire data and extension
notifications remain available only through the protected protocol journal.
Stable ACP agents may advertise a `category=model` config selector, which
remains a native configuration path. Task Monki lists an agent's models from one
temporary session, and selects each model in it when the
session also advertises a `category=thought_level` selector, and records the
efforts each model then offers, without the provider's `default` sentinel. An
agent can change its list meanwhile: a model that it no longer takes is left out,
and one that it adds is read too. The adapter keeps that catalog for the current process, and clears it on shutdown, process loss, executable
reconfiguration, or an observed authentication or account failure. Task Monki does
not poll, discover at startup, discover merely because New Task or Settings
opened, or persist the catalog as a task-owned settings observation.
Selected-runtime palettes show model loading and retry inside the menu; the
adapter retains a typed catalog failure until retry succeeds. Other stable ACP session-only
catalogs remain scoped to the provider session that advertised them and do not
leak into New Task selection.

The Provider inspector renders only the safe semantic-neutral `BOOLEAN` and
`SELECT` controls projected for the attached session. Each control retains its
provider-owned ID, label, grouping, exact value/choices, and mutability, while
the enclosing set carries local/provider session ownership and a revision of
the catalog the user saw. The renderer never parses the opaque native blob to
discover actions. Electron IPC and the authenticated development HTTP API send
only `{controlId, value, revision}` plus durable ownership. The service rejects
active or recovery-required runs; the adapter rejects stale revisions, wrong
types, unknown controls, and choices the provider did not advertise before
mapping the control internally to the exact ACP or profile-extension method.
No arbitrary ACP RPC or opaque provider metadata is accepted from the
renderer.

Stable session features are negotiated independently:

- `session/new`, `session/prompt`, `session/cancel`, and `session/update` are
  baseline.
- `session/resume` is used only when advertised.
- `session/load` is the fallback only when `loadSession` is advertised. Its
  replayed history is isolated from live run output.
- The stable `category=model` config selector is the only model path. An
  explicit model or reasoning effort fails clearly when the agent did not offer
  that exact value.
- A profile without a `defaultModelProvider` serves many providers' models. The
  selector's value then names the provider first (`anthropic/claude-sonnet-5-5`),
  and the model is kept as provider and model apart, with the agent's own name for
  it, which leads with the provider. One model from two providers is two rows. The
  only default is the model that a new session of the agent starts on.

Session setup preserves evidence at the boundary where it was observed.
`session/new` is recorded as the provider-selected pre-configuration state
with that response's journal reference. Requested mode, model, and config
mutations are applied afterward; their projected final state is recorded as a
`TASK_MONKI_RESOLUTION`, optionally citing the final mutation response, and is
never relabeled as provider-reported settings. A later real settings update or
resume response can independently provide provider-confirmed state. Immediately
before every prompt, Task Monki revalidates the complete requested native state
and applies only values that differ. Config mutations are accepted only when
the response returns the complete configuration and confirms the requested
value. An explicit reasoning effort uses an advertised stable
`thought_level` selector; no other catalog metadata is assumed writable.

Streaming materializes agent text/thoughts, tool calls and diffs, plans, usage,
native config updates, artifacts, and structured app events. Every text delta
remains an individual protocol journal entry. The normalized projection uses
one ordered per-run buffer instead of rewriting the full item and run snapshot
per token: output is appended at a 75 ms or 64 KiB boundary, while item records
are materialized at prompt terminal, runtime loss, shutdown, or an explicit
memory bound. Exact inherited credentials are redacted across delta boundaries;
an unresolved terminal prefix becomes a marker in its owning item rather than
being persisted as provider text. A 256-transition output bound also flushes
pathological streams that alternate text and reasoning on every delta. The
adapter retains at most eight live text parts per run and 4 MiB across the
runtime, counting normalized item text, its artifact copy, and redaction carry.
Capacity eviction materializes the oldest part without dropping its journal
evidence. Buffered text is stored in bounded-size segments so tiny or empty
deltas cannot create an unbounded chunk array. Ordinary artifact append failures
are attempted at most three times. An append whose outcome is ambiguous is
never retried; either exhausted path discards retained bytes, quarantines that
process generation, and requires explicit run recovery. A coalesced item
publishes one activity event, whose `coalescedEvents` count makes the compaction
visible. Permission requests are correlated with the preceding ACP tool-call
state because the protocol permits a request to contain only a `toolCallId`.
Permission choices retain the provider's opaque option IDs. Task Monki
intersects the offered choices with its own command/path/network policy and
sends back the exact ID selected under the provider's own label; it never
chooses the first option merely because two options share a semantic kind.
Grok preserves a provider's remembered option when the profile and
current operation pass Task Monki's policy; the UI identifies that the provider
owns the remembered choice's scope and lifetime. Remembered rejection remains
available when offered. Reserved Git/GitHub delivery commands,
outside-worktree file scope, disabled-network requests, and execution requests
that remain opaque after correlation fail closed. The user chooses among exact
native choices where the access mode asks; no access mode ever automatically
selects a remembered option. Task Monki never implements a provider grant by
writing repository files or silently changing global configuration.
Only `end_turn` completes a prompt successfully. `cancelled` interrupts it;
`refusal`, `max_tokens`, and `max_turn_requests` fail it with a bounded provider
diagnostic. Other empty, read-only, and no-change `end_turn`
responses remain valid completions. Each provider message is its own item, and
a turn's final message is its last one with text, as Codex records
its own: a draft pull request's description, a Design turn's reply and
the run's reply quote it. The earlier messages stay in the task's transcript;
the Design screen shows only the reply. A provider that sends no message id
streams the whole turn into one message.

## Security and execution policy

ACP does not attest an OS filesystem or network sandbox for the provider
process. Claude and OpenCode therefore expose `on-request` and `never`, which the
app names **Ask me** and **Full access**. Grok also exposes `auto-accept-edits`,
and Claude its own `auto` mode (below), both as **Approve for me**. **Read only** stands first where the agent has it.
All run with `DANGER_FULL_ACCESS`, required network, and the user as reviewer.
These policies control only responses to permission requests the provider sends:
`on-request` asks the user, `auto-accept-edits` chooses an exact `allow_once` only
for verified in-worktree mutations, and `never` automatically chooses only an exact
`allow_once`. Remembered options always
require an explicit user choice and remain provider-owned. These modes do not
claim process confinement.

In Claude's `auto` mode a second model judges each action (`reviewingModeId`). Its settings
are `on-request` with the reviewer `auto_review`, so a request that still comes goes to the
person. A model or an organization can lack the mode, and claude-agent-acp then accepts
edits by itself. So a session asks until its model is set, takes the mode by its mode
option, and reads in the answer which mode it is in. Where that is another one, it asks
again and the turn does not start. The model list tries the mode with each model
(`unavailablePresetIds`), so a person sees it before they send.

An access mode decides an agent's questions, so the agent must ask them. Claude
starts a session in `auto`, or in the person's own `defaultMode`. The profile's
`askingModeId` puts every session into the mode that asks before its next prompt,
and a turn does not start where that fails. A mode that the person chooses in the
session's own controls stays, also after a restart. Grok gets the same by
`--permission-mode default`.

A turn's end is the end of its work. What Claude Code starts in the background would outlive
the turn, and Claude Code would then start a turn of its own that no prompt asked for. The
profile's `environment` turns off background commands, background subagents and scheduled
prompts, and lets a command run for up to an hour in the turn. `claudeCodeOptions` denies
`Monitor`, `ScheduleWakeup` and `Workflow`, which these switches leave. A server that a
turn needs is started by the shell (`&`). Something else can still wake the agent, such as
a hook of the person's own: a tool call that arrives while no turn is open gets
`session/cancel` at once (`cancelEndsOwnTurn`), which ends that turn before the tool runs.
Neither reaches a process that a command itself left running.

OpenCode asks for nothing by itself. Task Monki starts it with rules that ask
(`AcpOpenCodeLaunch.ts`), as `OPENCODE_CONFIG_CONTENT`, which OpenCode reads after
the person's and the repository's configuration:

- Every turn runs in OpenCode's `build` agent, which asks before commands, edits
  and folders outside the worktree. The person's own `deny` rules become
  questions there, and their own default agent is used only where they choose it
  in the session's controls.
- OpenCode can still move a command to the background: the model asks for it, or the command
  runs longer than two minutes. No rule or switch turns that off. When the command ends,
  OpenCode starts a turn of its own, which `session/cancel` does not end. Task Monki answers
  its permission requests with `cancelled`, so OpenCode's tools change nothing then. The
  command itself can still change files after the turn's end. The result of such a call names
  its process (`rawOutput.metadata`), so the turn's end asks once whether that still lives
  (`backgroundCommand`), and the chat says that the turn left a command running. No message
  says when the command ends.
- Subagents are off. OpenCode runs each in the background and ends the turn
  without waiting for it, so the worktree would change after the turn's end. The
  tools that manage OpenCode itself are off too: other sessions, worktrees and
  schedules.
- The processes of one runtime, in all its lanes, start one after the other
  (`startInTurn`). In a new home, OpenCode sets itself up at its first start, and where
  two do so at once, one server ends and its `opencode acp` never answers. A lane waits
  until the start before it answered, failed or was stopped, never for a turn.
- Everything that only reads runs in a process of its own (`ownProcess`), which loads
  nothing of the repository's OpenCode configuration: a plugin of the repository is
  code, and it would run as the session opens. Claude has a switch for each session in
  its place (`claudeCodeOptions`), which also keeps the session to its folder, its Git data
  and the task's files (`ClaudeReadingReach.ts`). Both leave out the project's instructions too, so
  the first message points the agent to them (`unloadedInstructionsNote`).
- Reviews, prompt refinement, side chats and chats without a task run in
  `task-monki-read-only`, an agent that Task Monki adds and that only reads in the
  worktree, except `.env` files. It asks for nothing,
  because OpenCode ends a turn when a request is declined. The Preview
  conversation, whose person can answer, runs in OpenCode's `plan` agent
  (`previewModeId`).
- **Always allow** is not offered: OpenCode saves it for the project, where the
  person's own OpenCode would follow it.
- A message that starts with a slash is sent as plain words. OpenCode
  answers a prompt that starts one of its commands at once, while the command
  still works.

Antigravity's own settings can turn its questions off in every mode
(`toolPermission`, allow rules). `--cli_dir_name task-monki` gives its ACP server a
settings folder without them, below the person's own, whose login and
conversations it keeps. The person's deny rules are not read there either, so
Antigravity offers `on-request` alone, as **Ask me**. It only works on tasks, on the login
that the person made in `agy`: `agy login --status` says whether there is one, and
Task Monki starts no sign-in. It runs with
`AGY_CLI_DISABLE_AUTO_UPDATE`, as Grok runs with `--no-auto-update`, and Settings shows
the sign-in command: `agy login`, with the program's path where it is a download.

Task Monki launches the managed Grok ACP process with
`--permission-mode default`, which makes approval behavior process-scoped
without rewriting Grok's global or repository configuration. Grok's native
allow/deny rules still apply before ACP requests reach Task Monki. The current
Grok ACP may offer only `allow_once` and `reject_once`; Task Monki displays those
exact choices and does not manufacture `allow_always` or a rule scope.

Grok Build on macOS uses a second, adapter-owned ACP process (the `READ_ONLY` lane)
for reviews, prompt refinement, side chats and chats without a task: every session
whose settings only read (`ownsTaskSession`). That process starts with Grok's native
read-only sandbox. It denies edit, write, and MCP tools and refuses shared
leader routing. Sessions of a task's main chat and of a Design stay on the writable
process.
Both processes use the same adapter, registry, runtime store, cancellation,
recovery, and cleanup paths.

Grok's read-only sandbox still permits writes to temporary directories and
`~/.grok`. Task Monki rejects repository roots, read roots, and linked Git
control directories that overlap these locations. It also fails startup when
Grok reports that the sandbox was not applied. The real mutation test runs
outside these writable locations and still requires Task Monki's independent
repository comparison.

Settings of a task's main chat that request a restricted workspace, read-only access,
network-disabled access, or an automated reviewer are rejected. Task Monki
does not silently downgrade these settings.

A turn that only reads gets the profile's read-only policy. A permission request that
such a turn makes is refused without a question to the person, except in the
Preview's chat. A profile without a `readOnlyTurnPolicy` (Antigravity) refuses the
turn.

Task Monki sends managed text attachments as embedded resources, once the agent
advertises embedded context. Negotiated ACP image support enables native ACP image blocks.
An unsupported media type fails before prompt submission.
Task Monki keeps attachment bytes and paths out of durable protocol records.

## Chats

`docs/workflows/CHAT.md` describes chats for every runtime. Three fields of a profile
say what its agent can do for them:

- `standingRulesMeta` puts a session's standing rules into its `_meta`, on create,
  load, resume and fork: Claude's as an addition to the system prompt, Grok's as
  `rules`. A profile without it (OpenCode, Antigravity) gets them as a block before
  the words of the session's first turn.
- `confirmsSteering` lets a message join the running turn through
  `_session/steering`, once the agent announces it. The message counts as taken only
  when the agent answers `injected`; any other answer opens the next turn with it.
  Claude's alone: OpenCode also offers the method, but can report a message as taken
  that the agent then does not read.
- `copiesSessions` makes a side chat or a branch a native copy through
  `session/fork`, with its own folder and rules. ACP copies a session to its end
  alone, so a copy needs the source's last turn, ended. Claude's alone; the other ACP
  agents get the chat's story.

Commands and skills come from the agent's `available_commands_update` and are offered
behind `/`. A main chat's session gets the MCP server `task-monki-chat-tools` while
the person lets agents use other chats.

Claude reports that it shortened its memory as a tool call of kind `think`. The profile's
`shortensMemory` names that call, and it is recorded as `CONTEXT_COMPACTION`.

An agent that announces `quota` is asked `quota/status` while the session that reads its
models is open, and its `quota/status_update` counts from then on (`AcpQuota.ts`). The methods
are not stable, so an answer of another shape counts as nothing known. The error `-32003`
can name when the limit ends. Claude announces it. OpenCode, Grok and Antigravity do not.

An agent can cancel its own turn after a refused request. Nobody stopped it, so what
it said is its answer; without a word the turn fails as ended without an answer.
**End it** in the chat ends the process of the session's lane, and the other turns on
that process end with it.

## Recovery semantics

ACP stable v1 has no prompt-status read method. `session/prompt` is a long-lived
request whose response marks completion of the whole provider turn, so Task
Monki deliberately gives it no generic RPC completion timeout. Setup and
control requests remain bounded. A slow but healthy coding turn therefore does
not enter recovery merely because it outlives the control-request deadline.

If the process disconnects, Task Monki cannot durably acknowledge a submitted
prompt, an interrupt deadline expires, or Task Monki restarts mid-turn, the run
becomes `RECOVERY_REQUIRED`. Once its process is gone, nothing can find a chat's turn
again: the adapter emits `TURN_LOST_EVENT`, and the run ends as failed, with "The agent
stopped unexpectedly." or "Task Monki closed during this turn." The next turn resumes
or loads the provider session when that capability exists. Task Monki never
automatically replays the ambiguous prompt. Pending interactions are made stale or
aborted on terminal/runtime loss. Once an interrupt deadline or runtime loss makes a prompt ambiguous, late
prompt responses, stream updates, and permission requests cannot silently
reverse the recovery decision.

Each runtime uses one application-scoped child process for its system connection
and one for each other connection, in the same pool. Grok uses one process for
normal work and one for shared read-only work. Sessions are never shared across providers or
process lanes. Several sessions can use one process lane. Stable ACP session updates
do not identify a Task Monki prompt or run. Consequently, an ambiguous prompt,
cancellation, permission response, or session-control update quarantines its
process lane. Task Monki invalidates that client generation before shutdown.
It unloads attached sessions, ends the chat turns that ran there as lost, and
never resends the uncertain mutation. Idle sessions can attach through a new
process. This lane-wide recovery scope is an ACP compatibility limitation.

Every inbound notification and permission request is tagged with the bound
client generation and server instance. Once quarantine or replacement
invalidates that generation, queued or late messages from the old process are
ignored even after a new process starts. They cannot append output, complete a
run, change a plan, or create an interaction on the replacement generation.
Process exit and orderly shutdown first drain every complete frame already
accepted from stdout. A failed drain safety-fences the runtime instead of
publishing a clean shutdown or allowing a replacement process to start. A line that
is no message, or an answer to nothing that was asked, is kept with the process's
diagnostics and changes nothing. A broken connection ends the process, and the next
turn starts a new one once that end is confirmed. After
an unexpected exit, a replacement process also waits for the exact prior
client's already-accepted adapter callbacks and loss reconciliation to settle.

Application startup passively reconciles persisted ACP runs independently of
executable discovery. Stale process records become lost, and the chat turns that ran
on them end as failed even when the configured CLI is no longer installed, without
starting an ACP process, attaching the provider session, or submitting any prompt.

## Deliberately unsupported today

- True pause, provider goals, general user input, and standardized subagent lifecycle
  (not in stable ACP v1).
- A provider-native detached review primitive. Higher-level review uses the
  shared prompt, repository comparison, and provider-native restrictions that
  are available.
- Full token input/output/cache breakdown: stable ACP reports current context
  `used`/`size` and optional cost, not the richer common breakdown.
- Automatic authentication flows and session list/delete/close UI. Task Monki
  supplies no general ACP MCP management surface. Sessions receive only the narrow
  app-owned bridge of their kind: a Design's, the Preview's or a main chat's. Runtime
  cleanup uses stable `session/close` when the connected agent advertises it. Release
  never starts a process only to close a session. It never closes a session
  with active or ambiguous work.

Focused tests include strict framing and bounds, stable-schema parsing, profile
launch-contract identity, config mapping, all opaque permission option kinds, policy intersection, ACP
process negotiation, and an end-to-end fake ACP agent covering session
creation, streaming, permission response, plans, and terminal completion,
definitive and ambiguous failures, durable-response failure, runtime loss, and
interrupt timeout with a late provider response. A long-turn regression proves
that `session/prompt` can outlive the bounded control timeout. A high-volume
regression verifies 512 ordered deltas remain 512 protocol journal messages
while producing one normalized item write and bounded output events.
Real provider smoke tests still require each external CLI, provider
credentials/account state, and explicit integration in application
composition; tests never contact provider services.
