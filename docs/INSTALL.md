# Installing Task Monki

## What you need

- An account for one agent: Codex, Claude Code, Grok, or Google Antigravity. OpenCode also includes models that need no account.
- [Git](https://git-scm.com/downloads). If it is missing, the first screen helps you to install it.
- Optional: a GitHub or GitLab account, to open pull requests or merge requests from Task Monki.
- Optional: [Docker](https://docs.docker.com/get-started/get-docker/), for a Preview that needs PostgreSQL, Redis, or Docker Compose.

## Install the app

Download the file for your system from the [latest release](https://github.com/RojhatToptamus/task-monki/releases/latest).

| System | File |
| --- | --- |
| macOS 14 or newer, Apple silicon | `Task-Monki-<version>-mac-arm64.dmg` |
| Windows 10 or newer, x64 | `Task-Monki-<version>-win-x64.exe` |
| Linux, x64 | `Task-Monki-<version>-linux-x86_64.AppImage` |

On macOS, open the DMG and drag Task Monki to Applications. The app is signed and notarized. If macOS blocks it, delete that copy and download it again.

On Windows, run the installer. It is not signed, so Windows can show **Unknown Publisher**. To continue, select **More info**, then **Run anyway**.

On Linux, make the file executable and start it. Keep it in a folder that you can write to, because an update replaces the file.

```sh
chmod +x Task-Monki-<version>-linux-x86_64.AppImage
./Task-Monki-<version>-linux-x86_64.AppImage
```

## First start

The first screen shows your repository, Git, and the agents. Only Git is required to select **Finish setup**. You can add the other two later.

If Git is missing, its row has one step. On macOS, **Install Git** opens Apple's installer. On Windows and Linux, **Get Git** opens the download page.

Any folder with a Git repository works. Each task gets its own worktree in another folder, and a branch that starts with `task-monki/`. Only a task that you start from **Checkout** works in a folder that you already have.

Commits carry the name and email address from your Git configuration. If Git has none, Task Monki asks once.

## Connect an agent

Open the agent's row on the first screen or in **Settings › Agents**, and choose how it connects:

- your plan, for example with **Sign in with ChatGPT**;
- an **API key**, which you paste and save. Claude does not offer this on Linux;
- the login of your own program, for example **Codex on this computer**.

OpenCode has no such choice. It uses the models that it includes and the providers that you set up in it.

Antigravity has no such choice either. You sign in with the command that its row shows, then select **Recheck**.

Task Monki uses the agent that you have if it is new enough. If not, it downloads one, and the row shows the size and the progress. You can cancel a download and continue later. If your network blocks it, choose a program that you have under **Options**.

You use your own account, at your own risk and under the provider's terms. The provider bills you for what an agent uses.

Design works on macOS. The first time, **New Design** offers to download its browser.

## What an agent can do

An agent runs with your rights: it can run commands, use the network, and read, change, or delete your files, also outside its worktree. On a task, only Codex runs its commands in a sandbox, and **Full access** turns that off.

Where Claude only reads, as in a review, its commands run in a sandbox on macOS and Linux. On Linux that needs `bubblewrap` and `socat`: without them Claude runs no commands there, so a review reads the files and not the Git diff or history.

You choose for each task what the agent may do. The names are the same for every agent, and the menu says what each means for the one you chose:

- **Read only**: it reads and answers, and changes no files.
- **Ask me**: it asks you. Codex asks before it goes out of the task's folder, the others before most edits and commands.
- **Approve for me**: with Codex, a second agent checks what it asks for. With Claude, a second model checks what it does. With Grok, edits in the task's folder pass, and it asks you for the rest.
- **Full access**: it never asks, and reaches all files and the internet.

A Design asks nothing. With Codex, its commands stay in its folder and offline, until you set **Internet access** in **Settings › Agents** to **Live**. Then they also reach the internet and other programs on this computer.

If a Linux computer blocks Codex's sandbox, no turn starts, and the agent's row says how to allow it.

## Connect GitHub or GitLab

You need this only to open pull requests or merge requests and to start tasks from them or from issues. Without it, the task page shows the `git push` command for your branch.

- **GitHub:** install [GitHub CLI](https://cli.github.com) and run `gh auth login`. Task Monki uses that login. You can also paste an access token in **Settings › Projects**. **Create a token** there opens GitHub's page with the permissions filled in.
- **GitLab:** paste an access token with the `api` and `write_repository` scopes in **Settings › Projects**.

Only github.com and gitlab.com are supported. If a branch goes to a fork or changes Git LFS files, you push it yourself.

### On a server of your own

Work on a server uses the GitHub login of this computer. The login never goes to the server. With **Add project** you can type `owner/name`, and the app brings that repository there. If you added a project by its folder, the app asks you before the server uses its repository on GitHub.

The server reads the repository while its page is open here. It pushes and opens pull requests only when you press a button for that, as you. It pushes only to the task's own branch. To end this, open **Settings › Servers** and choose **Take back GitHub access** in the server's menu.

An agent on the server, or another program of that account, can misuse such a step while it runs:

- It can read all of the repository.
- It can put other files on the task's branch than the page showed you, and write another text for the pull request. GitHub then runs the repository's Actions on these files, with the secrets that those Actions have.
- It can change the branch of a task on another computer, if that branch is in the same repository.

So read the changes on GitHub before you merge. A server does these things for GitHub only. It does not start tasks from issues or pull requests, and files in Git LFS stay pointers there.

## Updates

Task Monki looks for a new release at start and every six hours. It downloads one only when you select **Download**. You can also use **Settings › Updates**. The downloaded update installs when you quit the app, unless you turn off **Install on quit**.

## Where your data is

| What | Where |
| --- | --- |
| Tasks, settings, keys, and downloaded programs on macOS | `~/Library/Application Support/task-monki Data` |
| The same on Windows | `%APPDATA%\task-monki Data` |
| The same on Linux | `~/.config/task-monki Data` |
| Worktrees of tasks | `.task-monki/worktrees` in your home folder |

API keys and GitHub or GitLab tokens are encrypted with the keychain of your system. An agent can keep its own sign-in in a plain file in the data folder, so do not share that folder. Do not delete single files in it, because the app does not start with a damaged database.

Version 0.5.0 and older used a folder named `task-monki` beside this one. Newer versions do not read or change it.

If this version cannot read the data of an older one, the app says so and offers **Start fresh**. It then moves the old tasks, chats, and settings to a folder `storage.older-…` in the data folder, and starts without them. It changes nothing in that folder and does not read it. Your worktrees and branches stay.

## Remove Task Monki

1. Open **Settings › Agents**. Select **Sign out** for each plan and **Remove key** for each API key.
2. Open **Settings › Projects**. Select **Disconnect** for each token that you pasted, then revoke it on GitHub or GitLab.
3. Stop each running Preview. If it has a database, choose **Delete data**.
4. Quit Task Monki and remove the app. On Windows, uninstall it in the system settings.
5. Before you delete the worktrees, commit the work that you want to keep. Uncommitted changes are lost with the folder.
6. Delete the data folder and the `.task-monki` folder from the table above. If you used version 0.5.0 or older, also delete the `task-monki` folder.
7. In each repository, remove Git's entries for the deleted worktrees:

```sh
git worktree prune
```

Your repositories, commits, and `task-monki/` branches stay. Agents that you installed yourself stay too, with their own logins.
