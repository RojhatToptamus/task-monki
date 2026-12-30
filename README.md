<p align="center">
  <img src="./build/icons/256x256.png" width="96" alt="Task Monki logo" />
</p>

<h1 align="center">Task Monki</h1>

<p align="center">Tell Monki what you want. It leads your coding agents, and you decide what goes in.</p>

<p align="center"><a href="https://monki.work">monki.work</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-bot-dark.jpg" />
  <img src="./.github/assets/task-monki-bot-light.jpg" alt="Monki shows a finished landing page in the chat, with buttons to see the files, try the page or merge it" />
</picture>

Task Monki is a desktop app that runs coding agents on your own computer, or on a Linux server of yours. You can lead them yourself, or let a bot do it. Each task gets its own copy of the code, so several agents can work on one repository at the same time.

## Let Monki lead the work

Write to Monki as you would write to a colleague: "The start page is slow, and shops want their orders as CSV." It writes the tasks, picks an agent for each, and follows them until there is something for you to decide.

- **You see the result, not only the code.** Monki opens the changed page at a wide and at a phone width, and puts the pictures in the chat. This needs macOS and a [Preview](docs/PREVIEW_GUIDE.md) of the project.
- **A second agent reads each change.** Failed checks go back to the agent that wrote it.
- **It remembers.** Tell it once which agent does which work, what you never want to see again, or which number has to go down.

Going to bed? Say until when it can push and merge, and in which projects. In the morning, the chat says what happened.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-away-dark.jpg" />
  <img src="./.github/assets/task-monki-away-light.jpg" alt="Monki asks what it can do while you are away: approve commands, push, and merge what passed its checks and review" />
</picture>

Monki works while the app is open and the computer is awake. At first, it asks before each push and merge. You can add more bots, such as a reviewer or a product manager. See [Bots](docs/BOTS.md).

## Or work on a task yourself

1. Add a folder with a Git repository, or begin a new project. Then write a task.
2. An agent works on it in a separate Git worktree, on its own branch. You see its plan, commands, and questions.
3. Read the change beside the chat. The guide explains it part by part, and a review by another agent marks what is wrong. Send that back with one click.
4. Commit under your own name. Then open a draft pull request on GitHub or a merge request on GitLab, or push the branch yourself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-review-dark.jpg" />
  <img src="./.github/assets/task-monki-review-light.jpg" alt="A task with its chat on the left, and on the right the guide through the change, with a finding of the review at the line that causes it" />
</picture>

All tasks stand on one board, those of Monki and your own.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-dashboard-dark.jpg" />
  <img src="./.github/assets/task-monki-dashboard-light.jpg" alt="The Task Monki board with tasks in Ready, In progress, Review and Done" />
</picture>

## More

Task Monki reads Git and GitHub itself. What an agent reports about its own work is shown as a report.

There is more when you need it:

- **Chat** talks an idea through, with a project or without one. **Make it a task** turns the chat into work.
- **Servers** run the agents on your own Linux server. They go on there when you close your laptop. See [Work on your own server](docs/INSTALL.md#work-on-your-own-server).
- **Preview** starts the app from a task's worktree, with its services and databases. You approve the commands first. See the [Preview guide](docs/PREVIEW_GUIDE.md).
- **Design** builds an interface from a brief, on a canvas. It needs macOS and downloads its own browser.

## Install

Download Task Monki for macOS (Apple silicon), Windows, or Linux from the [latest release](https://github.com/RojhatToptamus/task-monki/releases/latest). Task Monki downloads the agent that you choose, and helps you to install Git if it is missing. Windows and Linux builds are experimental.

The [installation guide](docs/INSTALL.md) covers the first start, agents, GitHub and GitLab, where your data is, and how to remove everything.

## Agents

| Agent | Account |
| --- | --- |
| Codex | ChatGPT plan or OpenAI API key |
| Claude Code | Claude plan or Anthropic API key |
| Grok | SuperGrok plan or xAI API key |
| Google Antigravity | Google account |
| OpenCode | The models that OpenCode includes, or providers that you set up in it |

You use your own account, at your own risk and under the provider's terms.

## Before you start

An agent runs with your rights: it can run commands, use the network, and read, change, or delete your files, also outside its worktree. On a task, only Codex runs its commands in a sandbox, and **Full access** turns that off.

Use repositories that you can recover, and do not run prompts or repositories that you do not trust. Task Monki is experimental software.

Your tasks and worktrees stay on your computer, or on your server if you work there. Task Monki sends no usage data. Each agent sends your prompts and code to its provider.

## Run from source

Use Node.js 22.23 or newer, npm, and Git.

```sh
git clone https://github.com/RojhatToptamus/task-monki.git
cd task-monki
npm install
npm start
```

To change the code, read the [contribution guide](CONTRIBUTING.md). Report a vulnerability as the [security policy](SECURITY.md) says.

## License

Task Monki is released under the [MIT License](LICENSE). Third-party software is listed in the [Third-Party Notices](THIRD_PARTY_NOTICES.md).
