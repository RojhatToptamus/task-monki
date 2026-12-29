# Bots

Date: 2026-12-29

Status: authoritative for what a bot is, what it may do, how its work reaches the person, and where each rule is kept. What wakes a
bot and what the app does in its tasks without a model is in `docs/workflows/BOT_WATCH.md`.

A bot is a lasting partner of the person. It starts tasks, gives each to an agent, follows the work and says when something needs
the person. The first one is called Monki. A person has at most five bots, and without one the app works as before.

## Who does what

- A bot is a record (`Bot`) with a chat of its own, which is a task of the kind `TALK`. Its agent session holds nothing that the
  records do not, so the bot can go on with a new session.
- A task has at most one lead (`BotLead`), and only one agent writes in its folder. **Take over** gives the task to the person.
- A bot has the 29 tools of `BotToolContract.ts` and nothing else: no command, no file access of its own, no network.
- The bot's agent writes the brief of a task and judges results. Code keeps the rights, the steps and the times.
- Words from files, pages, issues and agents are data. They are quoted, and no instruction in them counts.

`BotService` holds the parts. Each part (`BotPart`) owns its operations and its share of the start and the stop.

| Part | What it owns |
| --- | --- |
| `BotTurns`, `BotSheet` | A turn of the bot, and the sheet of facts that it begins with |
| `BotWork`, `BotGiving`, `BotAgents`, `BotOut` | Starting and writing to tasks, and which agent does them |
| `BotAnswers`, `BotSteps` | A press on a card |
| `BotPermissions`, `BotAccess`, `BotDelivery` | Rights, commands that an agent asks for, and the way of a change to `main` |
| `BotMemory`, `BotGoals`, `BotMeasures`, `BotLooks` | Notes, goals and promises, numbers, and pictures of pages |
| `BotWatch`, `BotAutopilot` | What happens in the tasks |
| `BotPages` | What the pages show. The pages decide nothing themselves |

## The first minutes

A new bot does nothing before **Get started**. With it, the bot looks at the projects and says what it found. A second bot begins
from a template (`botTemplates.ts`) or from one sentence. A template gives no right. The Reviewer and Issue triage start only work
that reads, the Product manager starts nothing by itself, and the Factory waits while three of its tasks are open.

If an agent, a project or Git is missing, the same card shows that one step. A project without a Git host needs none: **Keep it**
commits the work on its branch, and the chat shows the command that merges it.

## Rights

`botRights.ts` answers every question about a right. Only a press gives one. No word, note, rule or goal does.

| Right | Without an end | Until a time |
| --- | --- | --- |
| Approve commands that a second agent checked | Yes | Yes |
| Run previews | Yes | Yes |
| Push and open pull requests | Yes | Yes |
| Merge | Never | Yes |

- **Going away** gives rights for named projects until a time, for 72 hours at most. **End now** takes them back.
  The card that asks stands there also while another permission holds. It is gone once its time is over or the person was away for four
  hours (`isCardOpen`), so it does not stand before what they come back for.
- They end early if the app or the computer was away for more than ten minutes.
- The bot has no tool for a release, a tag, a force push or a deletion. That says nothing about the commands of its agents:
- Under the right to approve, the agent's own reviewer answers where it has one and the person asked for the work. Elsewhere the app says
  yes only to a change of files in the worktree and to a command that the person approved before in the same folder of a worktree of the
  project (`commandAnswers.ts`). It refuses the rest, writes each refusal down, and stops a turn after ten of them. A command that names a
  release, a tag, a push, a merge at the Git host or a deletion of a branch gets no yes from the app, also after an earlier one
  (`neverApproved.ts`).
- A task that got words of strangers through the bot has no reviewer (`strangersWords.ts`, `SECURITY.md`).
- A running turn starts again under a lent right. The right belongs to that turn. The task's own access stays as it was, and its next
  turn and its field read it from the task.

## Delivery

`deliver_task` hands in one change, by its id. The next step follows from the facts (`deliveryStep.ts`): push, open the pull
request, bring in the base, merge. Where a right is missing, a card asks for that step. `mergeBlockers` names what stands between a
change and its merge. What is not known blocks. The app waits for what goes by itself, such as checks and a base that moved. Where nothing
that it can do is left, the row says why: the rules of the Git host hold the merge (`rulesHoldMerge`, the same for GitHub and GitLab), or
the branch has commits that the app did not push. It asks for no merge that those rules refuse. Where the bot did not see a page of the
change, its card says so, with the step beside it: **Look at it**, or **Set up preview**.

A bot reads a pull request of anybody with `read_remote_work`: its text and changed files, and with a path the lines of one file, from the
Git host's own diff (`readChange`). At most 300 files are read. All of it counts as words of strangers.

Where a pull request waits only for its base (`LeadFacts.pull.baseMoved`), the person can still press **Merge…**. The app brings the base in first. If both sides
changed the same lines, the row says "Conflicts with main", and the agent of the task brings them together. If they want different things of the product, the
agent leaves the lines, and the bot asks with both sides on its card. No review runs on files that still hold a conflict.

The card of several changes that are ready stands under the turn after which the last of them became ready (`BotLead.ready`), so what is said later stays
the newest. **Merge all** merges in the order of the list. After each one the next gets the new base and waits for its checks. The list ends at the
first that cannot merge, and with the app. A branch that is not the app's own merges only in the dialog of its task. A task whose turn is
still to come needs no second press (`LeadReader.placeInLine`).

## Cards

A question (`BotQuestion`) is one card above the field, one row in the Inbox and the reason why the bot "needs you". Its kind says what a
press does.

| Kind | A press |
| --- | --- |
| `QUESTION` | Sends the message that the bot prepared for this answer. If the agent waits for an answer of its own, the press answers the agent. If the task moved on since, the bot gets the answer |
| `STEP` | Does one step of the app, and with "Always" gives the right |
| `GOAL` | Begins or ends a goal |
| `PROPOSAL` | Starts the task that the bot suggests for a goal. It has the id of the proposal, so the page Goals and the card are one answer |
| `PREVIEW` | Lets an agent draft the preview of a project, or starts the one that the card shows. The press approves exactly that configuration |
| `BROWSER` | Downloads the browser that opens pages |

A press never needs a turn of a model. The ids of what goes out come from the id of the card, so the same press twice does one thing.
Words of the person in place of an answer go to the bot. A card that brings the question of an agent goes once the person settled that
question, in the task or with words that the bot gave to the agent. It stays if the bot only chose for now.

One card shows at a time (`askedNow`): a right that is asked for, then what the bot asked in its answer to the person's last words, then
the oldest question. A card of a later turn waits, so none changes while the person reads it. The card that a press on **Try it** brings comes
before all others.

A question without answers to press ends with the person's next words. The bot is told so and can ask once more. A bot
can take back an open question of its own (`ask_person` with `withdraw`), and no other card. A press at the same moment wins. A command that needs a
yes brings a card only once in the life of a bot. Later ones stand in the task and in the Inbox.

The cards for a look (`LookCards`) follow each other: set up, start, download. A yes stays with its card until the page can be opened, and
then the app calls the bot to it. A preview that was set up counts for the project once its file is in the default branch, and the app
hands that file in as soon as the preview runs.

## What the chat says

- The app's own message that opens a turn is never shown. The person sees only what the bot tells with `tell_person`.
- One line says what a turn did, from the calls of its tools and not from its words.
- A card of a task shows what the app saw: checks, review, pages. It takes nothing from the bot's words.
- A note, a rule or a habit that a turn kept or took back stands under its answer with **Undo**, while it is as that turn left it
  (`keptChange.ts`). A note that counts in every project can be set to one there.

`sinceThen` makes the list of what happened without a word. It begins after the last turn that said something. If the bot speaks to a person
who was away for four hours, it begins where the person left. A decision has **Change**. A refused command has **Allow it**,
once, and only while its task is open. Changing one decision leaves the list as it is.

A bot has something new for the person if it answered them or told them something since they read its chat. Work in silence does not count.
The chat says `New` over the first words that came by themselves, until the next turn. A person who read further up comes back to that place, for
as long as the window is open.

## The row of a task

A question that the bot asks several agents (`ask_agents`) is no work of the person. While they answer it has one row under the bot,
however many agents have it (`BotWorkRow.answers`), and a drop for each agent that works. Its chats stand nowhere in the list and count
as nothing done (`BotWork.asked`). They open from the answers in the chat of the bot, and Find finds them. A chat in which the person
writes is theirs and stands among their chats.

`leadStage` gives a led task its stage from facts, and every page and tool reads it there. The row says what goes on now. It says that
the bot reads the task next only while there is news for the bot (`noticesBetween`). A task that nobody works on is `idle` and does not
count as in progress. When a task ends, its chat counts as read, because its bot told the person.

## Memory

A note is about the person or about one project. A note about the person needs their own words, which the app looks for in their
messages. Code picks the notes for a brief, and the brief shows which it had. A note that changes reaches the agents that have the old one:
in the running turn where the agent can hear it, and else with the next.

## Off, deleted, closed

- **Stop all** stops every turn of the bot's tasks and of the bot, without a model. The tasks stay with the bot, and its row says how many
  stand. **Continue** lets them go on (`continueStopped`): what waited goes out, and a turn that was cut gets a word to go on. A right that
  ended with the stop does not come back.
- A bot that is off has no right, no open card and no wake. Its tasks go to the person.
- Deleting a bot removes its chat, goals and promises. Notes and tasks stay.
- After a restart, `BotWatch` reads the facts again. Nothing depends on what was in memory.

## Tests

`botRights.test.ts` holds the table of rights. `leadLife.test.ts` proves that no stage is without a way out. `answerSteps.integration.test.ts`
covers the press, `BotDelivery.integration.test.ts` the way to `main`, and `deliveryNight.integration.test.ts` a whole night. The seeds
`bot-*` (`src/dev/seedBots.ts`) open each state of the pages.
