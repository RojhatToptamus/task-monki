# Agent progress and Overview

This document describes the task page's Overview and how provider activity becomes
what the page shows. `CHAT.md` describes the chat itself: messages, pauses,
sessions, copies and versions. Task Monki owns workflow and verified local
evidence. Provider messages, plans, and tool reports remain telemetry.

## Surfaces

The page of a task is its main chat. The Overview, the Review and the Preview stand on a sheet beside it
(`TaskWork`), or over it where the window has no room for both. The board's four lanes stand at the start of the
Overview's History as the task's lifecycle track (Ready › In progress › Review › Done). The task's own stage is
emphasized and carries a glyph when it needs the user or has failed. Its status word is stated once, by the
Overview.

Overview leads with the Now panel: the step the task needs now. Its owner
follows the UI priority in `docs/PRODUCT_WORKFLOW.md`: a pending agent request,
a missing or failed checkout (no turn can run without it), a turn that ended
badly, work in flight, PR Status while a pull request is
unmerged, finishing, then setup; a closed task shows how and when it ended. A merged
pull request hands the panel to finishing. Each owner brings its existing controls —
the request's decisions, Continue work, Restore or Reconnect, PR Status, the
next-action model, Start work — so no control gains a second meaning. Its
title states the state in the board card's word, or what the agent is doing
("Codex wants to run a command", "Codex is working", "Codex is reviewing").
While the agent works or reviews, the panel quotes its latest progress beneath
that title; a running review also offers Stop review. A run that
still waits on a request that is no longer open says so rather than reading as
ordinary waiting.

While the chat is in view, the panel does not repeat what the agent asks there, and offers no step that only leads to
the chat.

Below the panel, flat sections follow the lifecycle: the files that Task Monki captured after a completed run, or "No
file changes" (a turn that changed no file beside earlier changes says so), then the agent review once one exists, and
PR Status when a pull request exists and does not hold the panel. Before a pull request exists, Create draft PR is one
of the finishing actions while finishing holds the panel, and a PR Status section offers it otherwise. The record
follows: the pull request, Preview when a worktree exists, the text of the issue or the pull request that the task came
from, **How it works** (agent, model, effort, access, branch, base, and who leads or drives) and History: each entry's
event, source and time, with its evidence in the full ledger. What was asked and what the agent reported stand in the
chat.

The chat of a task (`ChatView`) is the same as on the Chats page. Before the first message it shows what the task asks for, with **Start work**, unless the Overview beside it has that step.
One thread holds the person's messages, the agent's prose, one line for each group
of finished steps, plans, and answered questions. Each turn ends with one row: what
happens now, how the turn failed with the step that helps, or Copy and Branch; and
on its right the files that Git counts, which open that turn's diff. The dock below
holds the agent's request, the waiting messages with their causes, and the field.

The title stands on the first line of the page, or on the first line of the work while that covers the chat.

The main chat, side chats, the Preview's chat, the Chats page and a Design's
conversation use the same parts (`src/renderer/ui/chat`). A Design keeps its own
turns, versions and waiting messages.

## History and evidence

`chatThread` builds a chat from the task's records. `agentSession.sessionTurn` makes
each run one turn: the message that opened it, then the messages that joined it,
normalized agent messages, reasoning summaries, native plans, and tool activity in
the order they were observed. Provider `USER_MESSAGE` echoes can contain generated
text and are excluded. A final-message projection is a fallback when the same text
is absent from normalized messages. A turn that took the chat over in a new session
offers the exact text that its agent got.

Activity follows the existing provider-neutral projections:

```text
Provider adapter/materializer
  -> AgentItemRecord / AgentPlanRevisionRecord / InteractionRequestRecord
  -> runActivity / overviewRunActivity (src/shared)
  -> agentSession / chatThread
```

Tool rows summarize file reads, searches, edits, commands, verification commands,
web/MCP work, and compaction. A group of finished steps is one line that opens;
the step under way stands in the turn's last row with its latest output. File
paths are relative to the worktree where available. Tools retain their start
position as completion arrives, and grouping does not cross agent prose.
Native plan updates stay at the first plan's position, rendered as a checklist:
a check for done, a dot for the current step, a ring for what is left. The plan
never spins; the turn's last row carries the motion. A
terminal run marks a stale active step unfinished, stopped, or failed, in words
on that step only, without changing provider steps. No plan data means no
synthetic checklist. Agent reviews are not part of a chat; the Overview and the
Review show them. Why a turn failed comes from `src/shared/turnFailure.ts`:
known causes have Task Monki's words, and any other shows the agent's own. A run that only
reads, such as a review, shows no words of the agent's program (`readingFailure`).
Tool disclosures show bounded command, output, and error excerpts. Full protocol
payloads and provider diagnostics stay in Debug. A terminal
run cannot leave a stale item looking active. This changes its presentation,
not the historical provider record.

Changes come from Git, independently of agent prose. A turn's own count and diff
compare the files before and after it (`RunRecord.changes`, trees in the private
store of snapshots). The Overview's list of files uses the turn's post-run
`GitSnapshotRecord` against the task's base and opens it in the Review. Provider
completion and claims about tests do not become verified Task Monki outcomes.

The thread follows new words while the reader is at its end and keeps their place
otherwise; **Go to the end** resumes following. A chat with news opens at the first
turn that ended since the person looked. A page that holds only the newest turns
reads earlier ones as the reader nears the top.

Run identifiers and terminal diagnostics stay in Debug. The task's request and its
attachments stay in the first message of its chat.

## Ownership

`ChatService` owns every message from the moment it is stored, and the `chats`
and `chat_messages` tables hold them with unsent words. The runtime store owns
sessions, runs, delivery, items, interactions, and recovery. The page asks the host
for what only the host knows, such as agents that hold every place
(`readChatWaits`), and decides nothing itself.

See `../architecture/PERSISTENCE_ARCHITECTURE.md` for storage limits
and `AGENT_REVIEW_WORKFLOW_LIFECYCLE.md` for review transitions.

## Verification ownership

- `src/shared/chat.test.ts` and `ChatService.test.ts` cover order, joining, pauses,
  edits, and what a restart does with messages.
- `TaskManagerService.chat*.integration.test.ts` exercise turns, copies, versions,
  branches, limits, and recovery with real SQLite and Git.
- `chatThread.test.ts` and `agentSession.test.ts` check causes, provider echoes, tool
  chronology, relative paths, and terminal activity.
- `src/renderer/ui/chat/*.dom.test.tsx` exercise the field, requests, waiting
  messages, side chats, and the Chats page.
- `TaskDetail.dom.test.tsx` retains historical evidence and workflow coverage.
- Provider adapter tests protect native requests, turn delivery, and reconciliation.
- Seeded browser and desktop verification cover layout, themes, long content,
  focus, scrolling, and real provider execution.
