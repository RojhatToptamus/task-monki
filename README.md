<p align="center">
  <img src="./build/icons/256x256.png" width="96" alt="Task Monki logo" />
</p>

<h1 align="center">Task Monki</h1>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-dashboard-dark.jpg" />
  <img src="./.github/assets/task-monki-dashboard-light.jpg" alt="The Task Monki board with tasks in Backlog, In progress, Review and Done" />
</picture>

<p align="center">
  <a href="https://youtu.be/ItbCXShonFo">
    <img
      src="./.github/assets/watch-demo.svg"
      alt="Watch the Task Monki demo"
      width="230"
    />
  </a>
</p>

Task Monki is a desktop app that runs coding agents on your own computer, or on a Linux server of yours. Each task gets its own copy of the code, so several agents can work on one repository at the same time.

## How it works

1. Add a folder with a Git repository, or begin a new project. Then write a task.
2. An agent works on it in a separate Git worktree, on its own branch. You see its plan, commands, and questions.
3. Read the changes, run them in a Preview, and ask another agent for a review. Send findings back to be fixed.
4. Commit under your own name. Then open a draft pull request on GitHub or a merge request on GitLab, or push the branch yourself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-review-dark.jpg" />
  <img src="./.github/assets/task-monki-review-light.jpg" alt="A review in Task Monki: what the change does, its parts in reading order, and the code of each part" />
</picture>

## Let a bot lead the work

Tell Monki what you want. It writes the tasks, picks an agent for each, looks at the changes, and asks you what only you can decide. Before you go, you can say until when it can push and merge. It works while the app is open. See [Bots](docs/BOTS.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/task-monki-bot-dark.jpg" />
  <img src="./.github/assets/task-monki-bot-light.jpg" alt="Monki shows a finished page, with buttons to see the file, try the page or merge it" />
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
