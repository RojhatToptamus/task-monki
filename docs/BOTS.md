# Bots

A bot leads several tasks for you. It writes the tasks, picks an agent for each, follows the work, and asks you what only you can
decide. The first bot is called Monki and works for all your projects.

A bot runs in the Task Monki app on your computer. While the app is closed or the computer sleeps, nothing goes on. The bot does
not work on your own server. It uses the limit of the agent that it talks through, in addition to the limits of the agents that do
the tasks.

## Begin

1. Open **Chats** and choose **Monki** at the top of the list.
2. Choose the projects that it can work in, and press **Get started**.
3. Write what you want, as you would write it to a colleague.

If an agent or a project is missing, the card shows that step first. **Cmd+J** (**Ctrl+J** on Windows and Linux) opens Monki from
every page.

For work with more than one part, the bot starts more than one task. Each task has its own agent and its own worktree. Open a task
at any time to read it or to write in it. **Take over** gives the task to you, and **Hand to** gives one of your tasks to the bot.

## What it may do

At first, the bot starts tasks, and asks before it pushes, merges, or runs a preview. Only a press by you gives it a right.

- **Access for agents**, in **Settings › Bots**, says who approves the commands of its agents: you, or a second agent for you.
- **Without asking**, in the same place, lets it run previews, or push and open pull requests, until you change it.
- **Going away…**, on the first line of the bot's chat, lets it approve commands, run previews, push, and merge. You choose the projects and
  the end, at most 72 hours ahead. The line over the chat lists what is allowed, and **End now** takes it back.

A permission also ends when the app or the computer was away for more than ten minutes. A bot has no tool for a release, a tag, a
forced push, or a deletion. The [security policy](../SECURITY.md#what-a-bots-agents-may-run) says what the agents of a bot can run
and what the app cannot see.

**Stop all**, in the menu of the bot, stops the bot and all its tasks at once.

## What it looks at before a merge

Another agent reviews each change. If a check on the pull request fails, the app sends the log to the agent, at most twice. After
that, the bot reads the cause and decides, or asks you. Where a project has a [Preview](PREVIEW_GUIDE.md), the bot can open the
changed page at a wide and at a phone width, and the chat shows you the pictures. It can also read the log of the preview when a
page does not work. Opening pages needs macOS and downloads a browser of its own. On Windows and Linux, the bot goes by the review
and the checks. You approve the configuration of a preview before it starts.

If a project has no Git host, **Keep it** commits the change on its branch.

## What it remembers

- **Memory** holds notes about you and about each project. You can change or forget each one. An agent gets the notes that fit its
  task.
- **Agents** says who does which kind of work, for example "Tests go to Haiku", and who takes over when that agent cannot work.
- **Goals** hold what you want to reach, such as a start page that loads in one second. The app measures the number itself. The
  bot suggests the next task or starts it, as you choose.

You can also say these things in the chat. Each answer shows what it kept, with **Undo**.

## More bots

**New bot** adds a bot with a purpose of its own. Write one sentence, or begin with one of these:

| Template | What it does |
| --- | --- |
| Product manager | Turns ideas into tasks that are ready to start |
| Software factory | Finds small things to fix, and brings you pull requests |
| Reviewer | Reads new pull requests before you do. It writes nothing on the Git host |
| Issue triage | Finds the issues that are real, and drafts replies |

You can have five bots. The Reviewer and Issue triage need a project on GitHub or GitLab.

## Remove a bot

**Settings › Bots** turns a bot off. Its tasks go to you, and nothing is lost. You can also delete each bot that you added. Its
chat, goals, and promises go with it. Your tasks and notes stay.
