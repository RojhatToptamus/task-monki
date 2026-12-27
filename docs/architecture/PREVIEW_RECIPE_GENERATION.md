# Preview agent

The Preview agent works in a chat of the task's Preview tab. It reads a copy of the
task's worktree, the configuration file, the runs and their logs, answers questions
about the preview, explains failures, and proposes `preview.yaml` changes. Its app-owned tools
only inspect and propose: the person reviews, saves, and separately approves
execution. Provider restrictions and their limits are described below. Previewhost remains
the parser and runtime owner.

## The chat

The Preview's chat has kind `PREVIEW`, one for each task or repository Design.
`docs/workflows/CHAT.md` describes its messages, pauses, Stop and what a restart does.
`PreviewAgent` adds only what is the Preview's own: its standing rules, its default
settings, one block of preview state after each message, and its tools. This chat
differs from a side chat in three points:

- Its agent may ask the person before it reads a folder outside the copy.
- A message never joins a running turn.
- It never begins as a copy of the main session.

Its session has role `PREVIEW`, and its runs have mode `PREVIEW` and purpose
`TASK_PREVIEW`. They are detached from the task's workflow: a Preview run never becomes
the task's current run, never moves the workflow phase, and never binds the task's
current session. The renderer keeps them out of the main chat
(`partitionAgentRecords`) and shows them with the chat's shared parts.

A repository-backed Design has the same chat on its own workspace. It
drafts the `preview.yaml` that the queued Design brief waits for. Its Preview runs
are the only non-`DESIGN` runs a Design owns. They never become Design turns, bind
the Design's current run or session, or appear in the Design conversation. The
Design detail projects them separately as `previewAgent`. Saving a
proposal also accepts the resulting workspace change, so the brief continues to
the application-selection step.

The first turn uses the default from Settings (**Models → Preview agent**), and the
person can choose another agent or model in the chat. Another agent starts another
session with the chat's story. Settings refuses an agent that cannot run the Preview
agent, or a model that its runtime would silently replace.

The chat reads its own copy of the worktree, so it works beside the task's agent and
beside a Design turn. A runtime that is turned off leaves the message not sent, with the
reason. In the browser development server the Preview agent is unavailable: its folder
requests need an escalatable approval policy that server refuses.

The permanent instructions are `PREVIEW_AGENT_DEVELOPER_INSTRUCTIONS`, which go into a
session once as its standing rules. Turns use each provider's read-only policy, with command and
file-change approvals rejected. A read outside the copy that the provider
asks about becomes an explicit read-only permission request for the exact folder
or file; a file qualifies only when its folder would. Home directories, their
ancestors, hidden folders (such as `~/.ssh` or `~/.codex`), application data
under home, system folders, writes and network access cannot be granted. Codex asks through its
permission tool, and an ACP agent through a read permission request, which Task
Monki answers with the agent's one-time choice. These inspection grants belong to the provider
turn/session, not to Previewhost's separate permission to run a service.

Codex otherwise enforces a read-only, offline sandbox. OpenCode runs in its `plan`
agent, in a process that loads no configuration or plugin of the repository, under
Task Monki's rules: they deny edits, commands, delegation and web
tools, allow reads and questions, and ask before external paths. Its
process is not confined and keeps provider network access. Claude ACP uses plan
mode, in a session that runs no hook and no MCP server of the repository. In live qualification it read a file outside the worktree without a
permission request, so only the instructions limit those reads. Plan mode
provides no OS sandbox or offline guarantee.

Before proposing a backend connection, the agent asks whether to use an external URL or a local backend repository, unless the person has already chosen. Project examples, a running port and earlier runs do not decide that preference. External services do not provide process logs; Preview-managed services do. The agent reads project facts before asking and keeps questions and summaries short.

Questions use each runtime's native structured question tool (Codex
`request_user_input`, ACP form elicitation). They arrive as
`USER_INPUT` interaction requests and are answered in the chat.

## App-owned tools

The Preview agent calls two Task Monki tools through the generic client-tool
bridge (`src/core/agent/clientTools`), the same bridge that serves
`inspect_design` to the Design agent. Codex receives them as dynamic tools; ACP
agents register a stdio MCP server (`task-monki-preview-tools`) whose grant is
bound to the active run. They need no person's approval: an ACP permission
request that correlates with the active run's own tool call is answered with its
one-time choice.

- `inspect_preview` with `what: "status"` returns the configuration file name,
  each run with its services and outcome, the requirements that block a start,
  the failure diagnosis and the proposal under review. It also lists registered
  repository checkouts with observed branches so the agent can offer concrete
  choices. This inventory grants no file access and never switches branches.
  Secret requirements include their service bindings, never values. The agent
  proposes references; the person supplies values through Preview's concealed
  requirements dialog before execution approval. `what: "logs"` returns
  the last lines of a run's output, optionally for one service. Logs are
  Previewhost's redacted output; file contents are not repeated because the
  agent reads its copy of the worktree directly.
- `propose_preview_configuration` submits a complete `preview.yaml` with a
  summary and notes. `PreviewRecipeGenerationService.propose` validates it and
  returns the exact problems when it is rejected, so the agent repairs and
  resubmits in the same turn. A valid proposal becomes the task's draft and the
  renderer opens it in Configuration with a diff.

The agent reads the copy with its normal file tools, under the same
read-only boundary as a side chat. The instructions forbid
reading `.env` files and credential files; configuration values that are secret
are always written as secret references. These file-reading instructions are
not a filesystem access control: the provider can read every file in the
copy. Task Monki does not supply stored secret values to its Preview tools.

## Validation and acceptance

Validation uses Previewhost's `parsePreviewSpec` after strict YAML 1.2 parsing.
Drafts are limited to 64 KiB. Aliases, merge keys, tags, duplicate keys,
`fromEnv` inputs, runtime identities as names, secret-like literal environment
values, implicit package acquisition (`npx`, `npm exec`, `dlx`), and commands
that conflict with trusted framework facts are rejected with the reason.
`PreviewFrameworkCapabilities` derives the trusted Next.js command and lockfile
installation job from the root manifest and lockfile; proposals that run Next.js
must use that command, keep its review comment, and depend on exactly one
installation job.

A proposal lives in main-process memory until it is saved or discarded. The
service keeps the original file bytes and the framework facts it validated
against; the editor revalidates edits against the same facts, and **Save**
compares the reviewed bytes before replacing the file atomically. A file that
appeared or changed since the proposal refuses the save. Acceptance never
approves or starts the application. Discarding, task deletion and shutdown drop
the draft.

The copy must be unchanged when the agent proposes, when its turn ends, and when the
person saves. A changed or unverifiable copy refuses the proposal, or fails the turn and
discards it. A turn whose agent never got the words read nothing: it keeps its own reason,
and the proposal stays. This detects persistent changes in the copy; it does not provide filesystem
confinement or undo external effects. Saving a proposal waits for the active turn to
finish. The task's agent can change the worktree meanwhile without an effect on the
proposal: only the configuration file itself is compared before it is replaced.

## Hosts

The client-tool bridge is configured in every host
(`clientToolMcpExecutablePath`, `clientToolMcpServerPath`,
`clientToolCredentialRoot`); the packaged app ships
`client-tool-mcp-server.mjs` beside its resources. Messages go through the chat
operations (`src/shared/host/operations/chats.ts`), and proposals through
`previewAgent.ts` beside them.
