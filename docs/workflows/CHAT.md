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

## The chat of a bot

A bot talks with the person in a chat of kind `TALK` with `Task.botId`, in the folder without a
project. Its agent gets the app's rules and tools in place of its own, and nothing of the person's
rules, skills, memory or servers (`CodexAppServerAdapter`, `AcpRuntimeProfiles.botSession`).

The agent's session holds nothing that the app does not know. A session begins with the bot's rules
and a sheet: what the person wants, the projects, the open work, and the last words of both sides, all from
the app's records (`BotSheet`). Of each project it says whether its pages can be looked at: by the
`preview.yaml` on the default branch, and by whether the person approved one of its previews. A led task says there
that its preview runs or failed, and `read_task` has the rest: the state, the services, the recipe and the
end of the log (`ApplicationPreviewService.report`). The rules name
what the app has beside tasks, and where. For any other question about the app a bot says that it does not know. A session that goes on gets the time and what changed since then. So a lost
session or another agent needs no story of the chat, and the chat shows none. Another session also begins:

- after 55 minutes of quiet, when the agent's cache is cold;
- when the rules changed, such as with another name, purpose or project of the bot;
- before the agent would shorten its memory (`beginsFresh`).

Where a chat of a bot differs:

- The person's words wait for no free place, and the end of a turn does not hold them. Only a limit or a missing
  sign-in does. After a restart they go out by themselves.
- The app can open a turn too, with news (`ChatMessage.wake`). It goes out after all of the person's words and
  never into a running turn. One that did not go out is dropped, because the app makes the news from its records again. No
  list shows it, and only what the bot sends with a tool reaches the person. `docs/workflows/BOT_WATCH.md` says when.
- An answer in the letters of another language is asked for once more, in the same session. The answer of that turn stands
  in the place of the first one (`rewriteOf`).
- A turn has 60 calls of tools and ten minutes, and one that the app opened has 16 calls. After that each call answers
  that it is enough, and then the app ends the turn.

What its page shows (`BotChat.tsx`), with the same thread and field as every chat:

- **One line says what a turn did** (`turnLine`), made from the results of the bot's calls and never from what a model
  wrote. It begins with "Thinking" at the press and keeps its height. There is no plan and no step of the agent.
- **A turn that the app opened** shows while it works, and then only what the bot told or showed the person in it.
- **The card of a finished task** (`ResultCard`) shows what the app saw: the pictures of its pages, and one line for its checks and its
  review. It stands under the words of the last turn that showed it (`show_task`, `BotLogEntry.shows`), or at the end of the chat
  where no turn did. A task that went on says where it is now. What an agent claims stands as a quote that says it is not verified.
- **An answer that may be asked for again is held back**, so the person reads one answer and never sees it replaced. If the second
  turn brings no words, the first answer shows.
- **A name in an answer is a link only if the host knows it** (`BotPage.refs`).
- **Words of a turn that is gone** come from `listBotSaid`, page by page, in the order of the messages.
- **What happened without words** is one list after the last words. After four hours of silence the bot tells it in a few words,
  and the list under them has all of it, with what the person can still change.
- **A press on a card answers at once.** The card comes back with the reason if the host did not take it.
- **The app itself asks one question**, as the person gets started and has open tasks: who looks after them
  (`BotWork.askAboutOpen`). A yes makes the bot lead the chosen ones. It starts nothing in them and changes no agent.
- **An agent says itself whether it can speak for a bot** (`BOT` in `agentExecutionSupport.ts`). One that cannot now stands
  in the menu with its reason.
### Its tools

A bot works through the tools of `BotToolContract` alone. `BotTools` runs their calls one after the other. Each call finds
what it names by a short id or an exact name, asks `mayDo` for the right, and answers with text of limited size. A call that
does not fit answers with one sentence that says what to do instead. The steps of a turn stand in its row of `bot_log`, with
real names and without a word of the model.

- A call is known by its run and its own id. The same call again gets the same answer and does nothing twice, also after a
  restart: the answer stands with its step, and what a call makes has an id that comes from the call (`madeFrom`). So the same
  call of `look_at_page` finds the pictures that it took.
- `BotReader` reads a project as its default branch has it, or the worktree of a task. It reads what Git lists, so nothing that
  is ignored or outside, and it follows no link. A name that begins with `.env` is refused everywhere.
- Text of files, agents, issues, reviews and logs stands between marks that carry a random word (`quoted`).
- A wish of the person becomes a note, a rule or a habit only with their own words as a quote (`BotMemory.saidBy`). No note
  gives a permission.
- The person comes first: while they write in a task, and ten minutes after, the bot changes nothing there. **Stop** on their
  word does not wait.

### The tasks that it leads

A task and its lead are made in one step (`createBotTask`), and then the first message goes out under an id that the lead
reserved. Where the app closes between the two, the next start sends it (`BotWork.start`). The task starts from the default
branch as its Git host has it now. If the host does not answer, it starts from the last commit known here, and the bot reads
that with its next turn. The person's branches and folder stay as they are.

A message of a bot carries `fromBot`. After it stands a block that says who wrote it, with the person's own words that led to
it (`BotTurns.along`). Each new session of the task begins with the person's notes that count there, and with what the bot
only noticed as something else. If a note changes, an agent that takes words into its turn hears it at once, and every other
one with its next turn. A text that the app wrote for the agent, such as the log of a red check or the files of a conflict,
stands in the chat in a few words (`fromBot.says`) and opens there.

A question of the bot about a task holds a message for each answer. The press sends it without a turn of the bot
(`BotAnswers`). If the task moved on since then, the answer goes to the bot as the person's word.

### Who works on them

`pickAgent` (`src/shared/botAgents.ts`) decides who does a piece of work, and the first of these counts: the person's
choice in the menu of the task, their words for it, their rule for this kind of work with its backups, the bot's own
choice, their default. What the person chose for a task is moved by nothing that the bot does. A rule stands against the
bot's wish until the agent failed twice in the same way (`sameFaultTwice`), or until nothing that the rule names can work.

- `readAgents` says what the app knows of each agent: whether it takes work, its models and efforts, what it can do, and
  how much of its limits is used. What an agent does not say stays unknown. A model or an effort that it does not have is
  refused with what it has (`readChoice`), so nothing else runs in its place.
- The bot leaves a part of each agent's longest limit to the person (`Bot.leaves`). Only their own choice uses it.
- New work asks, in the agent's own terms (`accessSettings`), and never has the agent's preset. Whoever answers in the
  person's place is lent to each turn (below) and never stands in the task. No bot gives more, and more that the person
  gave to one agent does not go over to the next.
- A choice in the field of a task is the person's too. The app compares the settings of the chat with those that the bot
  gave (`BotGiving.heed`).

A task can change its agent, model or effort in the middle (`BotGiving`). It keeps its branch, its files and its chat.
The change is a message of the bot that carries the new settings (`fromBot.begins`). It opens a turn of its own, before
all that waits, once the running turn is over. So two agents never work in one folder. The agent gets the chat's story,
the person's own words, and what the bot says of the work until now. The lead holds the change until the task has it
(`BotLead.giving`), and the next start of the app ends one that was cut.

The row of a task shows the model and the effort that really ran (`ranOtherwise`). Only what the agent reported that turn counts. While a turn runs that began before the last choice, the row names who works now and who comes next
(`BotWorkRow.works`). The card of a finished change names who changed its files, whoever has the task since.

Several agents that are asked the same question each get it in a chat of their own that changes nothing. None hears of
the others. Their answers come to the bot together, and stand as rows under what it says of them (`BotPage.answers`). One that comes later stands only under the turn that had it.

## What a bot's right changes in a task

A task that a bot leads is an ordinary task, and its access is its own. While the person lets somebody else approve
(`mayAct` for `APPROVE`: until a time, or always), `BotAccess` lends each turn more, for that turn alone:

- The turn gets its agent's own reviewer in the person's place, where the agent has one that this model takes
  (`reviewedAccess`) and where it may decide (`mayBeReviewed`): only without a sandbox, and only in a task that words of
  the person began, that comes from no issue or pull request, and that no words of strangers reached. A reviewer
  takes a command that a brief names for the person's wish, also where the brief says that it is none. The sandbox,
  the network and full access are never lent.
- A turn of the bot that brings words of strangers before it (`BotToolCall.strangersSpeak`) keeps that in its own entry
  before it hands them out. What a turn of the same session starts or writes to from then on is marked
  (`BotLead.strangers`), and a reviewer at work there goes before the message does (`BotAccess.strangersCome`).
- A note that the bot noticed after such words is marked too (`BotNote.strangers`). It goes with no task until the person
  keeps it in Memory.
- What is still asked the app answers at once: yes to a change of files in the worktree, and to a command that the
  person approved before in the same words, the same folder and the same project; no to all else, and to each release,
  tag, push and deletion at the Git host also after an earlier yes (`neverApproved`). The request says so
  (`answeredBy`), and such a yes is no approval of the person. The turn hears at its start what a refusal means.
- A turn that began without the right and asks something starts over with it, once, in the same session
  (`ChatService.startOver`). It holds nothing: what waits goes on, or else a word to continue does.
- As the right ends, a turn with a lent reviewer starts over with the access of its task.
- After ten refusals in one turn the app stops it.

A turn takes its access from its task and never from the turn before it, so nothing that was lent stays.
**Stop all** ends the rights first, then every turn of the bot's tasks and its own. An agent that does not stop ends
with its program, unless a chat of the person runs in the same one.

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
| `NOT_SENT` | It could not be delivered. The words stay, with the reason, **Send again** and **Edit**. Where Git failed, the app says so in one sentence, and Git's own words stand behind **Details** |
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
the Preview's chat, and two to the turns that the app opens for its bots. **Start now** passes the limit once.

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

A chat opens at its end. If something was said since the person looked last, it opens where that begins, unless all of it shows
at the end. The same holds as the person comes back to the window (`useThreadScroll`).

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
