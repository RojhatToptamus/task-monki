# How a bot follows its tasks

Date: 2026-12-29

Status: authoritative for what wakes a bot, what the app does in its tasks without a model, and what a restart does with
both.

A bot is a lasting partner of the person that leads tasks. It learns what happens in them from `BotWatch`. Silence is the
normal case: without news there is no turn of a model.

## Compare, do not queue

`BotWatch` keeps no list of events. `readLead` reads the facts of a led task from the stores, and `noticesBetween` compares
them with `BotLead.seen`, what the bot was told last. A difference that needs a judgment is a notice. So nothing that
happens while the app is closed is lost, and what came and went between two looks makes no noise.

An event of a led task asks for a look one second later. A clock asks for one every 20 seconds, for what no event tells: a
promise that is due, an agent that gives no sign, a pull request that nobody read. There is one timer, it runs only
while a bot is on, and it compares the time, so a computer that slept changes nothing.

One look goes in this order:

1. A wake that ended is settled, and a permission that is over ends, by its time or because the app was away
   (`BotPermissions.given`).
2. For each task by itself: a task that is done ends its lead, or `BotAutopilot` does the one next step, or its notices
   are read.
3. One wake with all that is left.

The person's words and presses do not come through here. They count at once.

## What code does

`BotAutopilot` does the steps that need no judgment. Each runs beside the look, one for each task at a time (`Beside`). While
one runs, its task has no news. A step that fails waits 1, 5, 15, 45 and then 60 minutes. After three failures in a row the bot
hears of the task as it stands.

| The app sees | It does | The bot hears |
| --- | --- | --- |
| A change that nobody reviewed | Starts a review by another agent, and by the next one if that fails | The verdict, or that nobody can review it |
| A merge with the base whose files the agent brought together | Ends it with its commit, before the change is reviewed | Nothing |
| Checks that this change made red | Sends the log to the agent, twice for each pull request | The third failure, with the cause that `checkCause` read |
| Checks that were red on the base before | Nothing | Once, with their names |
| A turn that ended well, and its files are not read yet | Waits for its own reading, and reads again after a minute | Nothing. After three failures, that the app could not read it |
| A turn that ended with a fault | **Continue**, once | The second fault |
| A turn that a quit of the app cut | **Continue**, each time: that is no fault of the agent | Nothing |
| A turn or a review that the app cut because it ended without a quit | Goes on, once. After two in a row a card asks the person (`CrashCard`) | Nothing |
| A message that a provider blocked (`blockedReason`) | Nothing: the same words are refused again | At once, with the provider's words |
| The agent is at its limit, or signed out | Waits, gives the task to another agent, or asks the person (`BotOut`) | Only what neither a rule nor the person settles |
| The model of a task is gone | Goes on with the agent's own | Nothing |
| A turn ran on another model or effort than asked for | The row says it | That, once |
| A change that the bot handed in | The next step to its pull request and its merge (`BotDelivery.due`), where the person allowed it, and else a card | How it ended. After an hour of failures it gets the change back |
| The end of a task that another one waited for | Starts that one | That it will not be finished, where that is so |
| The end of finished work, a week ago | Removes the folder and keeps the branch | Nothing |

The app keeps its hands off a task while the person works there: from their message until its turn ended and ten minutes were
quiet. Only a merge that they pressed for goes on. If a task that only the bot can move rests for an hour after the bot heard
of it, the bot hears of it once more.

It keeps its hands off as well while the card about two ends without a quit is open: one of the turns may be what ends the
app, so neither the app nor a tool of the bot starts an agent there (`LeadFacts.crashed`). **Continue** lets one more turn
begin (`BotLead.letOn`). A quit between, or a turn that the app outlived, begins the count anew.

### When an agent is out

`BotOut` is the one place that decides it, with the pure rules of `src/shared/agentOut.ts`:

- A limit that ends within two hours is waited for, and a longer one where the task is nearly done.
- What the person chose for the task stays. A card offers another agent, and the sign-in or to wait.
- Other work goes to the backup of the person's rule, or to their default. An agent that had the task before does not get
  it back by itself.
- Where nothing of this fits, the bot hears it. What it leaves as it is goes on at the end of the limit.
- Once the app sees that the agent is back, the task goes on, once for each stop. A named end, a turn that ended well, or
  an account that is connected again shows that. A limit without a named end counts for an hour.
- A planned task checks its agent again before it begins.

Who reviews is `BotAgents.pickReviewer`: the person's rule, their choice for reviews, then any agent that can review now.
The author comes last.

The person's press on a task waits for a review that a bot is starting there. It is not refused for it.

If the app has as many agents at work as the person allows, a free place goes to the person's chats first, then to what a task
waits for, a review, new work, and a question to several agents (`PLACE_ORDER`).

## A wake

News wait 20 seconds for others and go out as one message. An agent's question goes at once. A wake never comes between the
person and their answer. Between two wakes lies a minute.

`Bot.wake` is stored before the message goes out, with the facts that it tells. Once the turn that read it ended well, they become
`seen`. A turn that failed, a message that did not go out and an app that closed leave `seen` as it was, and the same news
come again. So a crash at any point neither loses nor doubles a notice.

A bot has 30 wakes in 24 hours, and 80 while a permission is given. One task gets a third of them. Only wakes whose turn
ended well count. After a wake that failed the next one waits longer each time (`mayWake`). At the cap the news stay, the page
says until when, and **Continue now** lets one wake through. Above 95 percent of the limit of the bot's agent only questions
open a turn, and above 85 percent no goal is looked at.

A wake whose agent gives no sign for 15 minutes ends, because nobody sees that turn, and its news come again.

## A computer that sleeps

The watch compares times, so what became due meanwhile comes once at the first look: a promise, the end of a limit, the end of a
permission. A permission ends with the last sign before the gap, also where its time came later, because nothing was done after
it. The chat says so until the person writes again: whether the app was closed or the computer slept, what went out until then, and
what waits (`BotPage.lapsed`). Checks are slow only by the time at which the app read them.

`Bot.aliveAt` is the last sign of the app, written once a minute while something works or a permission is given. A gap of more than
ten minutes says that the app was away. Everybody who writes a sign does it with `withSign`, which keeps the gap in `Bot.awayFrom` and `Bot.awakeAt`, and
everybody who reads it asks `backSince` (`src/shared/botAlive.ts`). So it does not matter who comes first after a sleep: a permission
that was given before is over, and the silence and the length of a turn under way count from there, because its agent slept too.

## Promises and goals

`BotGoals` keeps both. A promise with a rhythm that the app slept through is kept once, and not for each day. One that watches a
list on the Git host wakes the bot only with new entries. A list that could not be read is not an empty one.

A promise with a rhythm goes on until the person ends it. The bot cannot take it back in a turn that the app opened. A goal with "Start a task"
takes no suggestion: the bot has to start the work.

A goal is looked at after a change of the default branch, a day apart or once a week. The app takes the number of a goal by
itself, without a model (`BotMeasures`), and what an agent claims never becomes one. A point on its line names the tasks that Git
has between two readings (`goalPoints`). A goal pauses after two refusals in a row.

The newest code is fetched as objects, and no branch of the person moves. So the page of a goal opens at the commit that was
fetched, and not at the default branch as this computer knows it.

A goal that the bot suggests is `PROPOSED` until the person's press on its card, and nothing looks at it before. When the bot calls
a goal reached that can end, the person has the last word with a card of the same kind (`BotAnswers`, `answerCard`).

## Tests

`manyAtOnce` runs a minute with four events in all of its 24 orders. `BotWatch` ends the app before, in and after a wake, and
measures an hour of twelve tasks at rest. `leadLife` takes each stage of a task to its way out. All of them run the real
host, stores and Git with an agent that does what the test says, and a clock that the test moves (`src/testSupport/ledWork.ts`).
`sleep` lets nine hours pass at once. `goalPage` measures a real page before and after a merge, and needs the pinned browser in
`.local/programs`.
