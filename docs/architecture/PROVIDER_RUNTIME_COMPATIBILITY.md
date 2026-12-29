# Provider Runtime Compatibility

Date: 2026-12-25

This document records the provider runtimes that Task Monki currently accepts,
the integration depth of each runtime, and the operational and security limits
that apply to it. It describes implemented behavior, not provider availability
in general.

## Support tiers

- **Native first-class integration**: Task Monki uses the agent product's
  native server protocol and has a dedicated adapter for its lifecycle,
  streaming, sessions, interactions, recovery, and native features.
- **Registered ACP compatibility integration**: the agent has its own durable
  runtime identity and provider-specific launch/profile rules, but Task Monki
  communicates through stable ACP v1. Only negotiated ACP behavior and
  explicitly implemented native session controls are supported.
- **Unsupported executable**: Task Monki has no validated runtime contract for
  the executable and will not start tasks with it or substitute it for another
  runtime.

An ACP compatibility runtime is still a distinct runtime, not a model-provider
alias. Its models, modes, configuration, credentials, process, sessions, and
telemetry are never routed through another provider. The tier describes the
depth of the protocol integration, not the importance of the provider. In
particular, “first-class runtime identity” does not mean “full native
integration”: Codex uses its native server protocol, while the ACP
runtimes use stable ACP plus explicitly captured extensions.

## Current runtime matrix

| Agent product | Runtime ID and launch contract | Tier | Current runtime coverage | Important limits and readiness conditions |
| --- | --- | --- | --- | --- |
| Codex App Server | `codex`; a resolver-selected native App Server stdio form | Native first-class | Native account and model discovery, threads, resume and fork, streamed turns, messages during a turn, native copies of a session, skills, interruption, approvals and typed user input, plans, usage, managed attachment delivery, shared read-only workflows, and native Design tool transport | Design uses the live Codex model catalog. Models that report image input are enabled. Text-only models stay disabled. Reviews, side chats, and prompt refinement use an attested read-only profile. Task Monki negotiates the experimental API family for generated `item/tool/requestUserInput` requests. It waits for `serverRequest/resolved` after each reply. True pause is unsupported. User input, terminal, and dynamic-tool protocol methods remain experimental. |
| OpenCode ACP | `opencode`; `opencode acp` | Registered ACP compatibility | The models of every provider that the person set up in OpenCode and those that it includes, each with its provider and its efforts; ACP streaming, tool calls and diffs, usage and cost context, permissions, form questions, cancellation, resume, modes, image input, shared read-only workflows, and Design MCP transport | OpenCode reports image input for the agent, not for each model. Subagents and OpenCode's own slash commands do not run. A command that OpenCode moved to the background goes on after the turn's end. Messages during a turn, copies of a session, true pause, and goals remain unsupported. |
| Grok Build ACP | `grok-acp`; `grok --no-auto-update --permission-mode default agent stdio` | Registered ACP compatibility | ACP streaming, tool calls and diffs, plans, usage and cost context, permissions, cancellation, provider sessions, image input, shared read-only workflows, and Design MCP transport | Design uses negotiated ACP image support. On macOS, read-only workflows use a separate process with Grok's native read-only launch contract. Task Monki denies edit, write, and MCP tools, checks repository state, and rejects roots in Grok's writable temp and state locations. Messages during a turn, copies of a session, goals, and standardized subagents remain unsupported. Structured user input is available only when Grok emits an ACP form elicitation. |
| Antigravity ACP | `antigravity-acp`; `agy acp --cli_dir_name task-monki` | Registered ACP compatibility, tasks alone | ACP streaming, tool calls and diffs, permissions, cancellation, provider sessions, model and thinking level selection, image input, on the login that the person made in `agy` | No review, side chat, chat without a task, prompt refinement, Preview agent or Design. `on-request` access alone: its ACP server reads a settings folder of its own, so neither the person's rules that allow nor those that deny apply |
| Claude Agent ACP bridge | `claude-agent-acp`; the separate `claude-agent-acp` bridge executable | Registered ACP compatibility bridge | The bridge provides ACP streaming, tools, diffs, plans, permissions, form questions, cancellation, modes, model selection, negotiated image input, messages during a turn, copies of a session, shared read-only workflows, and Design MCP transport. | This is not a direct native integration with the `claude` CLI. Task Monki creates and closes one temporary ACP session when the user requests the model list. It uses that session's standard model selector, so current choices such as Haiku and Sonnet are not hardcoded. Models are enabled for Design when Claude advertises image input. Background commands, workflows and scheduled prompts are off, because they outlive the turn. Read-only prompts use plan mode, but a packaged probe showed that plan mode can still complete a Write tool call. Task Monki rejects a result if its final repository comparison finds a change. Claude advertises additional directories, so Design sessions receive the app-owned skill root. Its AskUserQuestion bridge uses ACP form elicitation and resumes the same provider turn after Task Monki returns the answer. |

## Workflow support

| Workflow | Codex | OpenCode ACP | Grok ACP | Antigravity ACP | Claude ACP |
| --- | --- | --- | --- | --- | --- |
| A task's main chat | Yes | Yes | Yes | Yes | Yes |
| Message during a turn | Yes | No; it opens the next turn | No; it opens the next turn | No; it opens the next turn | Yes, where the bridge announces it |
| Side chat and chat without a task | Yes | Yes | Yes on macOS | No | Yes; plan mode |
| Side chat or branch as a native copy | Yes, after any finished turn | No; the chat's story | No; the chat's story | No; the chat's story | Yes, after the session's last turn; otherwise the chat's story |
| Tools between chats, in a task's main chat | Yes; dynamic tools | Yes; MCP tools | Yes; MCP tools | Offered through MCP; Task Monki does not recognize the calls as its own | Yes; MCP tools |
| Tools between chats, in a chat without a task | Yes; dynamic tools | Yes; MCP tools | No; its read-only process denies them | No | Yes; MCP tools |
| The chat of a bot | Yes, with a sign-in that Codex keeps in a file | No; its own configuration is there, and no real turn showed it yet | No | No | Yes |
| Review | Yes | Yes | Yes on macOS | No | Yes; plan mode plus repository comparison |
| Prompt refinement | Yes | Yes | Yes on macOS | No | Yes; plan mode plus repository comparison |
| Preview agent | Yes; dynamic tools | Yes; MCP tools; external reads ask first | No; its read-only process denies MCP tools | No | Yes; plan mode plus MCP tools; external reads are refused |
| Attached files | Any file by its path; model-gated image | Any file by its path; negotiated image | Any file by its path; negotiated image | Any file by its path; negotiated image | Any file by its path; negotiated image |
| Design | Catalog models that report image input | Session-catalog models when OpenCode advertises image input | Session-catalog models when Grok advertises image input | No | Session-catalog models when Claude advertises image input |

Reviews and prompt refinement use one shared read-only turn path. Side chats, the
Preview's chat and chats without a task are chat turns with read-only settings
(`docs/workflows/CHAT.md`). The Preview's chat has app-owned tools; see
`docs/architecture/PREVIEW_RECIPE_GENERATION.md`. It needs a read-only mode inside
the task session. Settings refuses a runtime whose read-only process takes no app-owned
tools (Grok Build) as the default of the Preview agent. OpenCode asks for
consent before reading outside the worktree. Claude reads through its own tools
without a permission request, so only the agent instructions keep it inside the
worktree; that is not filesystem confinement.
The prompt or the standing rules tell the agent not to modify files.
Each adapter applies its provider-native restriction when one is available.
Task Monki compares repository state before and after a review, a refinement, and a
turn of a side chat or the Preview's chat. It fails a changed or unreadable turn and
leaves detected changes as evidence. A chat without a task has no such comparison.

Codex and OpenCode use provider policies, not operating-system
sandboxes. Grok uses a separate provider process with an operating-system
sandbox. Every model transport still needs provider network access.

An agent speaks for a bot only where its request holds the app's rules and tools and nothing else.
`botRequest.integration.test.ts` keeps the requests of the installed Codex and Claude programs with a server
in the provider's place. Three things of Claude Code stay: a line for its billing, the line that names it as a Claude agent, and the path at
which it keeps a picture that a tool returned. An update of either program can add more, and the test then fails.

The shared ownership and lifecycle rules are in
`docs/architecture/AGENT_RUNTIME_ARCHITECTURE.md`.

This file records implemented protocol behavior.
It does not make a runtime unavailable only because it lacks a Codex sandbox.
Each workflow asks the adapter to qualify one concrete execution request.
A runtime without a read-only policy remains available for a task's main chat.
Managed attachments and Design transport use the shared provider runtime.

The Design row uses effective image capability from the live provider and model catalogs.
Packaged scenarios still verify instruction and skill access, image-result use,
candidates, Ready, Stop, and cleanup.
Representative generated designs remain regression and quality evidence.
One generated defect or visual miss does not disable working infrastructure.
A repeatable failure to finish within a product time bound can keep a pair disabled.

## ACP compatibility boundary

All registered ACP profiles share these implemented rules:

- Task Monki negotiates stable ACP wire protocol version 1 at process startup.
- `session/new`, `session/prompt`, `session/update`, and `session/cancel` form
  the baseline. Resume, load, and close are used only when advertised.
- Task Monki retains stable modes and non-sensitive configuration selectors with
  their exact IDs. The user can change them from the provider overview only
  while the session is idle. Provider-specific methods need an explicit,
  versioned profile contract.
- Actionable native selectors cross the service boundary only as typed,
  semantic-neutral boolean/select controls. Each set includes the exact local
  and provider session ownership plus an optimistic revision. Stale revisions,
  unknown controls, wrong value types, and unadvertised choices fail closed.
  The renderer does not parse opaque native state to invent controls.
- ACP model catalogs are provider-session scoped. Model discovery creates one temporary session, reads the standard ACP
  model selector, and closes that session before it publishes the choices.
  Every explicit model, mode, config, and reasoning choice
  is revalidated against the target session immediately before a prompt, and
  only values that differ from observed native state are mutated.
- The provider agent owns tool execution. Task Monki advertises its ACP
  filesystem and terminal client capabilities as disabled, while advertising
  the official boolean config-option client capability.
- Claude plan mode allowed a native Write tool call during the packaged mutation
  probe. Read-only workflows still use plan mode, but Task Monki accepts their
  result only when the final repository comparison is unchanged.
- Grok read-only turns, those of side chats and chats without a task included, use a
  separate process because its sandbox is process-scoped. Turns of a task's main chat
  and of a Design stay on the writable process.
- Permission choices return the exact opaque option ID advertised by the
  provider after Task Monki applies its command, path, and network policy.
- After Stop sends `session/cancel`, Task Monki answers a task turn's new
  permission or form request `cancelled`, also under Full access. A tool call
  that the agent started before Stop can still finish. The interrupt deadline
  stops the process if the turn does not end.
- Only ACP `end_turn` is successful completion. `cancelled` is interrupted.
  `refusal`, `max_tokens`, and `max_turn_requests` are failed terminal turns.
- An ACP provider can reuse one message ID for thought and final-answer chunks.
  Task Monki includes the stream kind in its durable item identity so one
  channel cannot overwrite the other.
- Files go by their path. The session gets the folder of its task as an additional directory where the
  agent advertises that, and otherwise Task Monki allows its reads there. A rule of Claude and of OpenCode closes
  the folder for changes.
  ACP image delivery follows the negotiated provider capability. Models from a
  live provider catalog inherit this agent-level ACP fact because ACP v1 has no
  per-model image field.
- `_session/steering` and `session/fork` are extensions, used only where the profile
  says so (`confirmsSteering`, `copiesSessions`): Claude's alone.
- True pause, provider goals, general user input, and standardized subagents remain
  unsupported.
- Stable ACP session setup accepts stdio MCP servers.
  A Design session receives one narrow app-owned `inspect_design` bridge.
  The adapter supplies the same descriptor on create, load, and resume.
  The adapter sends additional directories only when the agent advertises
  `sessionCapabilities.additionalDirectories`.
  Claude's supported path requires the capability and receives the app-owned skill root.
  Task Monki disables Claude Design if a future handshake omits it.
  The Preview's chat and a main chat receive a server with their own tools, by the
  same rules. Other session types receive none, and none but Design a Design directory.
  Grok uses its exact packaged MCP tool identity.
  Claude uses the exact public title, operation input, and Claude tool-name metadata.
  Task Monki accepts each representation only from its owning ACP profile.
  A sparse permission request must correlate with the exact prior tool item.
  Its display title is not authority by itself.
  A suffix match cannot receive automatic permission.
  A correlated request for the run's own Task Monki tool is accepted
  automatically through the agent's single one-time choice; without exactly
  one such choice it can only be declined.
  In Preview, a read permission request becomes a read-only
  permission approval for its exact paths. Granting it selects the one-time
  choice; other requests keep the command approval and stay decline-only.
  Shutdown and quarantine revoke active Design grants before the ACP process stops.
- Task Monki advertises the form mode of the
  [ACP elicitation contract](https://agentclientprotocol.com/protocol/v1/elicitation).
  It does not advertise URL elicitation.
  The shared AskUserQuestion form maps to the existing `USER_INPUT` lifecycle.
  Other form schemas use the existing `MCP_ELICITATION` lifecycle.
  The answer returns to the same blocking ACP request and provider turn.
  Process loss makes the request stale because Task Monki cannot replay an
  uncertain answer to a new provider process.
  Task Monki does not parse prose into requests.
- Task Monki does not expose ACP session list or delete as product operations.
  The [ACP delete contract](https://agentclientprotocol.com/protocol/v1/session-delete)
  can remove a session from view without deleting its files. Task Monki cannot
  use it as provider-history removal without a verified profile contract.
- Discovery proves only an executable identity and launch contract. `READY`
  requires a connected ACP v1 process and a successful provider session create
  or resume, which is where authentication, account, and model access are
  actually established.

Current ACP profiles are application-scoped per runtime identity. Grok and
Claude never share a process, but one profile process may carry
multiple loaded sessions for that profile. Because stable ACP session
updates do not identify the originating Task Monki run, an ambiguous prompt,
cancellation, permission response, or native-control mutation quarantines the
whole profile process. Every attached session becomes unloaded; the chat turns that
ran on it end as failed, and no uncertain mutation is replayed.
This blast radius is a known boundary of the ACP compatibility tier. It is not
presented as native per-session lifecycle parity.

Task Monki's automated ACP tests use bounded fake agents and captured protocol
fixtures. A particular installed CLI and provider account remain operational
only when their live initialization and session checks succeed.

## Security and operational boundaries

- Task Monki remains authoritative for task workflow, worktrees, Git, tests,
  GitHub delivery, and acceptance. Provider output is telemetry, not verified
  evidence.
- Codex can enforce and attest its managed workspace/process/network permission
  profiles. Selecting Codex full access intentionally removes that confinement.
- OpenCode allows every tool by itself. Task Monki starts its process with
  permission rules of its own (`AcpOpenCodeLaunch.ts`), which OpenCode reads after
  the person's and the repository's configuration, so no repository turns the
  questions off. An organization's managed settings still come last. The rules
  provide no OS sandbox: its providers, plugins, MCP servers, and tools run in a
  credential-bearing process with the permissions of the Task Monki user.
- The rules deny OpenCode's subagents. They always work in the background, and
  OpenCode ends the turn without waiting for them, so the worktree would change
  after the turn's end. The rules also deny the tools that manage OpenCode
  itself: other sessions, worktrees, and schedules.
- OpenCode read-only work runs in a process of its own, which loads nothing of the
  repository's OpenCode configuration (`OPENCODE_CONFIG_PROJECT_DISABLE`). A plugin in
  `.opencode` is code that OpenCode runs as it opens a session, and no permission rule
  holds it. A review of another person's branch must not run it. A provider that only
  the repository's configuration names is not there either. Work on a task loads that
  configuration. OpenCode 2.6.7 was tested both ways with a repository that has a plugin
  (`AcpOpenCodeLaunch.real.test.ts`).
- Claude Agent ACP sessions that only read load the person's own Claude settings alone
  (`settingSources`). A repository's hooks and the MCP servers of its `.mcp.json` are
  commands that otherwise run as the session opens, without a question. The project's
  skills and slash commands are not there either. Work on a task loads them all.
- Those sessions reach their folder, the repository's Git data and the files that the
  person attached, and nothing else of the account (`ClaudeReadingReach.ts`). Plan mode
  limits writing alone, so Claude Code's own settings do this. Its block on reads outside
  the working folders holds for its reading tools, and its sandbox holds for commands,
  which follow symbolic links that a branch can bring. The sandbox also keeps commands
  from writing in the folder. A refused read asks the person nothing. The web stays as it
  is, for Claude's tools and for its commands. A command that needs its own settings in the
  home folder, such as `gh`, does not work there.
- Plan mode tells Claude to run read-only tools alone, and Claude counts tools of the app
  that propose or send among the others. Where such a session has tools of the app,
  `planModeInstructions` says that they change no file. Claude Code takes these words in
  place of its steps for a plan and keeps its own rule before them, and no permission
  changes with them.
- Folders that the person opened for Claude in its own settings stay open
  (`additionalDirectories`, and the sandbox's `allowRead`). A branch cannot write those
  lists, because the repository's settings are not loaded. Nothing else in them opens
  more: an allow rule does not lift the block, and `excludedCommands` counts for nothing
  there. The person's deny rules, `CLAUDE.md` and skills work. An organization's managed
  settings can turn the rule on `excludedCommands` off. The MCP servers of the person are
  programs of their own, and this does not hold them.
- Claude Code has no sandbox on Windows. There the block stays, and a command that names
  something outside is refused. A command still follows a link in the folder. Git writes a
  branch's links as plain files on Windows, unless the person turned links on. On Linux
  the sandbox needs `bubblewrap` and `socat`. Without them such a session runs no commands,
  so a review reads files and no `git diff`.
- Claude Code 2.1.358 was tested on macOS with and without such settings
  (`ClaudeReadingReach.real.test.ts`). Its sandbox leaves an empty `.claude/.cc-writes`
  folder in the session's folder, which Git does not show.
- The same two switches leave out the repository's instructions for agents. The first
  message of such a session therefore tells the agent to read `AGENTS.md` or `CLAUDE.md`
  in the top folder (`unloadedInstructionsNote`).
- In that process, read-only work runs in an agent that Task Monki adds,
  `task-monki-read-only`, which can only read inside the worktree, and no `.env` file. The Preview
  conversation runs in OpenCode's own `plan` agent, which can also ask the person
  a question, ask before it reads another folder, and use the Task Monki tools.
- ACP agent processes own filesystem and network access, and permission events
  do not prove OS-level confinement. Claude and OpenCode expose `on-request` and
  `never` access. Claude also exposes its own `auto` mode, in which a second model
  judges each action, for the models that offer it. Grok additionally exposes `auto-accept-edits`,
  by selecting exact one-time provider options. Remembered options always
  require an explicit user choice. The normal Grok process does not
  use a Task Monki sandbox. Grok's separate read-only process uses its native
  sandbox. Task Monki does not rewrite provider or repository
  configuration.
- Grok read-only work uses a separate process with its process-start sandbox.
  It denies edit, write, MCP, and Task Monki permission requests. Task Monki
  still compares repository state after the turn.
- Claude Agent ACP plan mode allowed a native Write tool call. Its read-only
  workflows use a clear no-modification instruction and reject the result when
  the final repository comparison changes.
- Runtime children inherit only a minimal portable base environment. ACP
  children additionally receive a versioned, exact provider environment
  contract for credentials, cloud configuration, and documented runtime config
  locations. Prefix and wildcard inheritance are not used. Codex explicitly
  adds only its own `CODEX_HOME`; that state is not part of the portable base
  and cannot reach another runtime. Credentials and authorization-shaped values are
  structurally redacted before bounded protocol or diagnostic data becomes
  durable. Live protocol objects remain exact for routing; separate durable and
  renderer projections are sanitized. A credential-colliding actionable
  identifier is omitted or rejected, never rewritten into a placeholder that
  could be sent back to the provider.
- Browser-development agent execution requires an attested filesystem,
  process, and network boundary. The current ACP profiles do not satisfy that
  boundary.
- Normal provider use is a different trust boundary. The user selected an
  installed coding agent and its model. Task Monki does not require that agent
  to reproduce Codex's OS sandbox before it can receive an authorized prompt
  or selected attachment.
- Provider-native permission rules can qualify read-only workflows.
  These rules are native tool policies, not OS confinement.
  Task Monki records repository state before each applicable turn.
  It compares that state after the provider reaches terminal output.
  A changed or unreadable repository fails the turn.
  Task Monki preserves detected changes as evidence.
- A provider session remains owned by its original runtime. A task's chat can go on
  with another runtime when the person chooses it, in a new session. Task
  Monki does not migrate a session, silently fall back to another runtime, or
  automatically resend a prompt or interaction after ambiguous delivery.
- Runtime callbacks are generation-fenced. Late Codex App Server callbacks or
  ACP notifications/requests from a replaced process cannot update a
  replacement run. ACP quarantines the application-scoped profile process.

### Child environment contracts

The code-owned contract ID is part of runtime compatibility. Each contract is
an exact allowlist plus an exact sensitive-key list used for diagnostic
redaction; changing either requires a versioned review and contract tests.
All children also receive only Task Monki's small portable base environment
(`PATH`, home/user/shell, temp, and locale). Provider-owned state is never added
to that shared base.

| Runtime | Contract | Provider/config families admitted in addition to the base environment |
| --- | --- | --- |
| Codex App Server | `task-monki/codex-environment@v1` | `CODEX_HOME` only, the connection's own home for a connection Task Monki signs in; Codex configuration, authentication, and runtime state stay Codex-owned |
| OpenCode ACP | `task-monki/opencode-environment@v2` | OpenCode config file and folder; OpenAI/Azure, Anthropic/Claude, xAI/Grok, AWS Bedrock, Google/Vertex/Gemini credentials and configuration; user config roots; proxy and CA configuration. Task Monki sets `OPENCODE_CONFIG_CONTENT` itself |
| Grok ACP | `task-monki/grok-acp-environment@v1` | xAI/Grok credentials and base URL; user config roots; proxy and CA configuration |
| Antigravity ACP | `task-monki/antigravity-acp-environment@v1` | User config roots; proxy and CA configuration. No Google key |
| Claude Agent ACP | `task-monki/claude-agent-acp-environment@v3` | For the system connection: Anthropic/Claude, AWS Bedrock, and Google Vertex credentials and configuration; Claude config root; user config roots; proxy and CA configuration. For a plan or key connection: its own `CLAUDE_CONFIG_DIR`, none of the host's credentials, endpoints or provider switches, a key connection's one key, and the endpoint, providers and login method pinned where a repository cannot override them |

Before a task owns a worktree, packaged provider processes use the private
`provider-runtime` directory in the Task Monki profile. They do not use the
user home as a working directory. Task and Design sessions still use their
assigned worktrees.

The authoritative key lists are
`src/core/agent/codex/CodexEnvironmentPolicy.ts`,
`src/core/agent/ProviderEnvironmentPolicy.ts`, and the provider profiles in
`src/core/agent/acp/AcpRuntimeProfiles.ts`. Runtime executable override keys are
resolver inputs and are not inherited by provider children.

Runtime identity, capability, recovery, and evidence invariants are defined in
`docs/architecture/AGENT_RUNTIME_ARCHITECTURE.md`. Codex-specific protocol and
permission behavior is defined in `docs/APP_SERVER_ARCHITECTURE.md`.

## Design qualification evidence

A working tool transport does not prove Design quality by itself.
Current availability uses the connected provider and model image capabilities.
Packaged scenarios protect instructions, skills, native tools, image
results, candidates, Ready, Stop, and cleanup.
Representative design tasks also protect product quality as regression tests.
One generated defect or one visual miss is not an infrastructure failure.

Task Monki revokes the active turn grant when the turn ends.

Grok closes the MCP child when its session closes.
Claude advertises session close and resume support.
Task Monki applies the same turn-grant rule to all profiles.
