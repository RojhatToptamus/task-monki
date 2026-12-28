# Chats

A chat is one conversation between the person and one agent. Every conversation
in Task Monki uses the core that this document describes: a task's own chat, a
side chat, the Preview's chat and a chat without a task. A Design keeps its own
turns and versions. Its host gives them to the page as a chat (`projectDesignChat`),
and the page shows that with the same view.

## The life of a chat

These rules hold from the first message until the deletion, through every change below.
A change to a chat's lifecycle keeps them, and each one has its test.

1. **What the person gave to a chat, its agent can open** as long as the chat lives: in
   a later message, after a restart, with another agent, after the agent lost its memory, after `/clear`,
   in a side chat, in a review, in a branch, and as the chat becomes a task
   (`chatFiles.integration.test.ts`).
2. **Each file has an owner:** a draft, a message, its task until the first message has the file, or a
   Design's reference. A file leaves with its last owner, in the same write. A draft that no chat keeps goes at the
   next start (`TaskManagerService.chatRecovery.integration.test.ts`, `TaskManagerService.processRestart.test.ts`).
3. **A message and its files are stored together, once, or not at all** (the first of these two).
4. **A chat keeps its agent's session.** Only another agent or account, `/clear`, going back, a branch,
   becoming a task, or a loss begins another one. No setting and no file does
   (`CodexAppServerAdapter.integration.test.ts`, `AcpRuntimeAdapter.chats.integration.test.ts`).
5. **A session without the chat's memory gets its story and the list of its files**, and the chat says so
   (the same two).
6. **An agent opens nothing that the person gave to another task, and changes no given file.** Full access has no
   such limit, as its name says. Claude's and OpenCode's own tools still refuse the change there, and a command can make it
   (`CodexPermissionProfile.test.ts`, `ClaudeReadingReach.test.ts`, `AcpOpenCodeLaunch.test.ts`, and the
   `.real.test.ts` beside them).
7. **A fault stays where it is.** A damaged file is a fault of its message, and permissions that an agent
   refuses are a fault of that chat. The app starts, and the other chats go on
   (`damagedFiles.integration.test.ts`, `CodexAppServerAdapter.integration.test.ts`).
8. **Nobody is asked about a file that they gave** (`AcpPermissionPolicy.test.ts`).
9. **After its deletion the app keeps nothing of a chat** (`TaskManagerService.delete.integration.test.ts`).
   The agent's own record of the conversation belongs to the agent and stays.

| What a chat has | Who holds the truth | It ends |
| --- | --- | --- |
| Messages | `ChatService`, in SQLite | As the person removes one that no agent has, or with the chat |
| Unsent words and files | The chat's record and the attachment store | As they are sent or taken back, or with the chat |
| Files of messages | The attachment store, in the one folder of the task | With the last message that names them |
| The agent's memory | The agent's own program. The app stores which session it is | The agent decides. The app reads a missing one as a loss |
| What the agent may do | The chat's choice, which each turn hands over | With the choice of another |
| Agent, model, effort, access | The chat (`Chat.settings`), and the task's own as a default | With the chat |
| Worktree | The task, with Git as the proof | As the person removes it. The next message makes it again |
| Side chats | Chats of their own, with a read-only copy of the worktree | As the person removes them, or with the task |

| Change | What the agent keeps | What the person sees |
| --- | --- | --- |
| Another model, effort or access, or the internet on or off | Everything, in the same session. With Codex, a command that still runs in the background ends as the access or the internet changes | The next turn works with it |
| A new file | Everything | The file at its message |
| Restart of the app, archive and back, worktree removed and made again | Everything | The chat as it was. What waited is held |
| Another agent or account, or a session that the agent lost | The story and the files | How much of the story the agent got |
| `/clear` | The facts about the task and the files | A new beginning |
| Side chat, branch, going back, a chat that becomes a task | A copy of the memory where the agent can copy, otherwise the story. Its files | Where the chat came from |
| A turn that is stopped, fails or meets a limit, and an app that closes in it | What it had until then | The cause, and the step that goes on |
| A start that fails, a sign-out, a project that is disconnected | Everything | The message with the reason, and **Send again** or **Sign in** |

## Kinds

| Kind | Reads or writes | Lives as long as |
| --- | --- | --- |
| `MAIN` | The task's worktree. Its id is the task's id. | The task |
| `SIDE` | Reads a copy of the worktree that Task Monki made for it. It never waits for the main chat, and the main chat never waits for it. | The task, or until the person removes it |
| `PREVIEW` | Reads the same kind of copy, with the Preview's tools. | The task |

A chat without a task is a task of kind `TALK`. Its main chat reads the
repository's own folder. Its agent works in its read-only mode and is told to
change nothing. Task Monki does not compare the folder after a turn, because the
person works there too: the count on the turn shows what changed meanwhile. **Make
it a task** gives it a branch and a worktree (`makeTalkTask`). The next message goes
on there with the agent's memory. **Delete** removes it with its messages.

Such a chat can have no project either. It belongs to the app's own repository for that
(`Repository.noProject`): one empty folder under the profile, which all these chats have
in common, which no list shows, and in which no task can work. It is made again where it
is gone. Its agent is told that the folder stays empty. The tools for other chats find
none there, because these have nothing in common. **Make it a task** asks for a name and a
folder first and makes the project there (`createProject`): the folder with an empty
first commit, then the repository, then the chat goes to it and becomes a task in one
write. Where a step fails, the same name goes on from there. A folder with anything else
in it is never taken.

A side chat begins on its host with the first thing that it keeps: an unsent word, a
file, or a choice of agent (`updateChat` with `side`). Its first message gives it its
name. One that keeps nothing any more is removed. It opens with the main chat's agent.
If that agent only works on tasks, it opens with the agent of new work.

A review is not a chat. Its run has no `chatId`.

## The name

A chat stands under its first words until a name comes, and so does a task that the
person gave no title (`Task.namedByFirstWords`). The first name takes their place, once:
a later one changes nothing, and a name that the person gave is never replaced. Nor is
the title of a task that has a pull request. The branch keeps the first words.

Most agents name their sessions by themselves (`chat.named`). Only the session that the
chat began with names it. Codex sends no name, so the app asks its smallest model beside
the first turn (`CodexChatNamer`): in a thread that Codex does not keep, with the first
words, an empty folder and no tools. It is no turn, and it uses the App Server that
runs already. Where no name comes, as at a used-up limit, the first words stay, and nobody
is told.

A name is the text of a model: the app keeps one short plain line of it (`chatNameFrom`).

## What is not sent yet

One record holds what a person writes in one place: its id, its words, its files and
what it points at (`WritingPlace` in `src/renderer/ui/chat/writing.ts`). A place is a
chat, an old message that the person changes, the new chat, a Design or the new
Design. The record is no part of a view. It stays when the person opens another page.

- **Sending** takes the record out of the field. From then on the field is a new, empty
  record. One message leaves after another, in the order they were written.
- **Success** removes the record.
- **A failure** puts it back into the field, before everything that was written or sent
  after it. While nobody changes it, it keeps its id. The host answers a repeated id
  with the message that it has.
- **A lost answer** looks like a failure at first. When the page then shows the message
  after all, its words leave the field, and what was written since stays.

**Reply** beside a part of an answer that the person selected writes it into the same field as a quote, under what stands
there (`chosenPart`). It is no record of its own: from then on it is text like any other.

Nothing else clears words. **Cancel** takes back a changed old message, and Escape does
so only while nothing was changed. A step of the page that writes to the agent, such as
**Continue**, keeps its id in the same way (`WritingDesk.once`).

The host keeps the unsent words and files of a chat and of a Design, so they also
survive a restart. The new chat keeps its words, and its files only until the app
closes.

While the person changes a waiting message, that message and those behind it wait
(`holdChatMessage`). The old words do not go out while changed ones stand in the field.
Task Monki tells the host again every five minutes, because the host lets a held
message go after ten.

## Messages

Every message is stored before anything else happens to it. Its sender's side
makes its id, so a repeated send changes nothing.

| State | Meaning |
| --- | --- |
| `WAITING` | On disk, with a cause that the app can name |
| `HANDED_OVER` | With the agent's program |
| `READ` | There is proof: the message opened its turn, the agent named it, or the turn that took it ended normally |
| `NOT_SENT` | It could not be delivered. The words stay, with the reason, **Send again** and **Edit** |
| `NOT_KNOWN` | The answer to the delivery was lost. Task Monki never sends it again by itself |

A message goes to the agent's next step (`NEXT_STEP`, Enter) or waits for the end
of the turn (`AFTER_TURN`, Cmd+Enter). A message joins a running turn only where
the agent confirms such a message. Otherwise it opens the next turn. A message
with files, with a subject, with a review request, from another chat, or with a
command that starts with `/`, always opens a turn.

When the chosen agent's limit is nearly used up, one sentence stands under the field: how much
is left, and until when. It shows from 90% (`USAGE_SHOWN_FROM`): a tenth of the shortest window
is about one long turn. Below that, and for an agent that does not say, nothing shows.

The choice of agent, model, effort and access belongs to the chat, and the next turn
that starts takes it. A running turn keeps what it started with. While the choice
differs from that (`choiceMoved`), new words wait for the end of the turn.

`nextChatAction` in `src/shared/chat.ts` decides the one next thing for a chat.
`ChatService` runs one dispatcher per chat and does that one thing. It claims a
message in the same transaction that finds it waiting, so a Stop, a change or a
removal in between always counts. Before it starts a message, it settles the last
turn that ended.
`chatWaitCauses` names why each message waits. The renderer shows these causes and
decides nothing itself.

## Pauses

Stop, a failure, a limit, a sign-out and a restart hold what waits. The chat keeps
the cause (`ChatPause`), and the agent that ran into it. Held messages go out only
after the person's step beside the cause. The step is **Sign in** while the agent is
signed out, and **Send with** another ready agent while a limit lasts. In every other
case it is **Resume**. What the person writes after a Stop or a failure goes out at once,
before the held ones. A Stop belongs to the turn that it ends, however long the agent
takes. Archiving a task holds what waits in all its chats.

### Going on when a limit ends

Where the agent says when its limit ends, **Go on at 16:00** stands beside the other steps:
on the held messages, or on the stopped turn where nothing waits. This choice is the
person's step, taken ahead. The person makes it each time, and **Cancel** takes it back
(`Chat.goesOn`, `updateChat` with `goesOn`).

- At that time the held messages go out, or the word **Continue** where nothing is held. Both
  happen once: the plan and the message change in one transaction.
- Whatever the person does in the chat before ends the plan: a message, Resume, Stop,
  another turn, or archiving the task. If the last turn is not the stopped one any more,
  nothing goes out.
- If the limit still holds, the chat tries again after 5, 15 and 45 minutes, or when the agent
  says that the limit ends. A limit that ends more than two hours later is another one. Then, and
  after the last try, the chat stays as the limit left it. Another failure ends the plan.
- The plan is stored with the chat, so it survives a restart. While there is a plan, the host
  compares the clock every 20 seconds. So a chat whose time passed while the computer slept
  or the app was closed goes on soon after. Nothing keeps the computer awake for it.

An agent that does not stop can be ended with its program. One program can run several
chats, so the button names how many others end with it (`countChatsEndingWith`). The host
knows the person's reason before the program goes: the chat says **Stopped**, and the
others say that their agent was ended in another chat.

After a restart nothing goes out by itself. What was on its way is settled by its
stored run: read where the agent confirmed the turn, and not known where the words
had already left. Only a message whose run still waited here waits again.

A turn whose agent's program ended is over. The adapter says so with
`TURN_LOST_EVENT`, and `AgentOrchestrator` ends the run as failed with the reason.
Where Task Monki itself was closed, the reason says that, also when the agent later
calls the turn interrupted. The turn's last row then offers **Continue**. Where it is
not known whether the turn's own message arrived, only **Send again** stands. A turn that the agent does not
confirm any more stays `RECOVERY_REQUIRED` until the person presses Stop, or until
the next start finds it.

## Agents at once

As many agents work as the person allows in Settings › Agents (six by default, one to
twenty). Reviews and Design turns take these places too. A turn that asks the person
something gives its place to the next one. Two more places belong to side chats and
the Preview's chat. **Start now** passes the limit once.

## What the agent gets

The words go to the agent as the person wrote them. Everything that Task Monki adds
stands after them in blocks that begin with `[From Task Monki`. Text that comes from
outside the app cannot open such a block.

The standing rules go into a session once: into the agent's own field for them
where it has one, and otherwise as a block before its first words. They name the
folder, the branch and what the agent leaves to the person. They also ask it to make a
change before it ends its turn, and to claim only what it did.

A new session of the same chat gets the chat's story: the person's messages, the
agents' answers, each with its agent and model, and what Git shows, each up to a limit
(`handoverBlock`). The turn records how much of it the agent got (`TurnHandover`), and
the chat shows it. A new session begins when the person chooses another agent, when the
agent lost its session, or after `/clear`. After `/clear` it gets the facts and no
earlier words.

The app has commands of its own, which no agent gets: `/side` opens a side chat, `/back`
puts the last message into the field to go back to it, and `/clear`.

`/compact` is the agent's own: it shortens the agent's memory of the chat, in a turn of its
own. `/` offers it between turns, once the agent has had one, with the same words for every
agent. A second `/compact` changes nothing while the first waits or runs
(`isCompactCommand`). The turn shows **Shortened its memory**, as a turn does in which the
agent shortened it by itself.

Another model of the same agent goes on in the same session.

## Files of a turn

`TurnChangeCounter` counts what a turn changed, from Git trees before and after it.
The agent's own report of its edits is only a trigger to count again. The turn's
last row shows the count and opens the diff.

Where an agent says that it moved a command to the background, and the command still runs
as the turn ends, the turn says **Left a command running**. Nothing reports when it ends.

## Files of a chat

Every agent gets a file in the same way: the app's block after the message names it with its path
(`attachedFiles` in `src/core/chat/chatFiles.ts`), and the session can read the one folder that holds the files
of the task. An agent whose model takes pictures gets a picture also as a picture. Nothing of a file's content stands
in the words, so a long file costs only what the agent reads of it.

A session that does not remember the chat gets a list of all its files (`chatFiles`). The list stands beside the
story and not in it, because the story leaves out what is too long. It names the newest 100, and says how many
older ones there are and in which folder.

- A side chat gets the files of the main chat and its own. The main chat gets none of a side chat.
- A branch gets copies, under paths of its own, of the files until the answer that it begins at. So it goes on when
  its source is deleted.
- Another chat that reads this one gets the names and no path, because it could not open one.
- A file that is gone or damaged is named as that, without a path.

A file's name is the person's word. `quotedName` keeps it in one line, inside its quotes.
`docs/architecture/ATTACHMENT_LIFECYCLE.md` says what can be attached and how files are stored and delivered.

## Copies, versions and branches

An agent that can copy a session (`copiesSessions`) begins a side chat or a branch
as a native copy, with its whole memory. Another agent gets the story.

**Edit and go back** sends changed words from the place of an old message.
`ChatVersions` sets aside what stood after it as an older version, with the session
and the files of that time. What stands after a place follows the order of the turns,
as the agent's memory and the files do, not the order in which messages were written.
The person chooses whether the files go back too, and sees their own changes in the
list first. A file that Git ignores or that is above the size limit is in no version, so
nothing could bring it back. It stays as it is, on the way back and on the way forward,
and the page names it before the person chooses (`ReviewSnapshotStore.restorePlan`). New files can go with the changed words, beside those that the old message
had. **Return to it** brings back every message that stood in the older
version, and what was held in it. Nothing is lost on either way. The first message
that stands in a task's chat is the task's goal.

**Branch into a new task** makes a task from an answer, with its own branch, the
files of that turn and the agent's memory until then. The first message tells the
agent its new folder: its memory still names the old one. The same holds for a chat
that becomes a task. The branch keeps its origin, so going back to its first message
begins at that answer again.

## Chats of one repository

An agent finds and reads the other chats of its repository with `list_chats` and
`read_chat`. `ask_chat` asks a copy of another chat, so that chat goes on
undisturbed. The copy answers in words, which the app takes back: it has none of these
tools and is told of none. `write_to_chat` waits for the person's yes, unless the person
named that chat in the message that the agent works on. `reply_to_chat` answers such a
message once. Between two messages of the person, agents exchange at most six questions
and messages (`CHAT_EXCHANGE_LIMIT`).

A message between chats carries its sender and approves nothing. A setting in
Settings › Agents turns these tools off. An agent whose read-only process carries no
tools of Task Monki has none in a chat without a task, and is not told of them.

After a turn that changed files, `ChatLinks.checkConflicts` merges the task's tree
with the tree of each other open task of the repository, in memory. Both chats show
a conflict, before either branch is merged.

## The list

`listChats` returns every chat of the host with its state, archived ones too. With a
query it returns those whose name, words, branch or repository hold it, and the place
where the words stand. `ChatLinks` decides the state:

| State | Meaning |
| --- | --- |
| `NEEDS_PERSON` | The agent asks, the last turn failed and nobody looked since, a message is held for a reason that the person can end, or another chat's message waits for a yes |
| `WORKING` | A turn is under way or is being started |
| `WAITING` | A message waits for something that comes by itself, such as a free place |
| `QUIET` | Nothing of these |

A chat is unread when its last turn ended after `readAt`. The open chat sets `readAt`
once for each end. **Mark as unread** removes it (`updateChat` with `read: false`).

`pinned` on the main chat's record is its place among the pinned ones. `arrangeChats`
moves chats and Designs, and numbers all of them again. An archived chat keeps its
place, so **Restore** and Undo bring it back there. Archive is the task's own archive
(`transitionTask`, `reopenTask`); a Design has `archiveDesign` and `reopenDesign`.

## Where it lives

- `src/shared/chat.ts`: records, limits and the pure rules
- `src/core/chat/ChatService.ts`: the dispatcher, Stop, Resume, edits and recovery
- `src/core/chat/ChatTurns.ts`: how each kind of chat starts, joins and stops a turn
- `src/core/chat/chatPrompts.ts`: the standing rules and the blocks
- `src/core/chat/ChatVersions.ts`, `ChatLinks.ts`, `TurnChangeCounter.ts`
- `src/renderer/model/chat/`: what a chat shows, from the task's records
- `src/renderer/ui/chat/`: its parts; `ChatHost` is what a page gives them,
  bound in `chatHostBinding.ts`

The look of a chat is in `DESIGN.md` §10 and §12.
