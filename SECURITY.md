# Security policy

## Supported versions

Security fixes go into the [latest release](https://github.com/RojhatToptamus/task-monki/releases/latest). Older versions do not get fixes. The app can update itself to the latest release.

## Report a vulnerability

Do not open a public issue or pull request for a vulnerability. [Report it privately on GitHub](https://github.com/RojhatToptamus/task-monki/security/advisories/new) instead.

Include:

- the Task Monki version and the operating system;
- the steps to reproduce the problem;
- what an attacker can do with it.

Remove keys, tokens, and private code from logs and screenshots.

## What to expect

You get a first answer within seven days. If the report is confirmed, we work on the fix with you in the private report. When the fix is released, we publish an advisory. It names you if you want.

## What a bot's agents may run

The agents of a bot ask before they go beyond their access. While you let a bot approve commands for you, the app answers in your place. It says yes to a change of files in the task's own folder. It says yes to a command only if you approved it before in the same words, in the same folder, and in the same project. It says no to all else.

The app also says no to each command that names a release, a deployment, a tag, a push, a merge at the Git host, or the deletion of a branch. This holds even if you approved the same command before. You can still let such a command run once, by your own press on it. A push by an agent is not offered to you either, because the app pushes by a right of its own. The app reads the words of the command. It cannot see what a script does behind another name.

An agent that has a reviewer of its own can get more: a second model then decides on each command. The app does not see these commands, so the reviewer can also allow a release or a deletion. That model reads the message of the bot and can take a command in it for your wish. So it does not protect against a command that the message itself names. The app uses it only if all of this holds:

- The agent does not work in a sandbox.
- You asked for the task in your own words, or you handed it over to the bot.
- The task does not come from an issue or a pull request.
- No words of strangers reached the task through the bot.

Words of strangers are issues and pull requests, the answers of agents that the bot asked a question, a task whose agent searched the web, and each page that the bot opened, with the log of its preview. After the bot read such words, each task that it starts or writes to in the same conversation loses the reviewer for good.

These do not count as words of strangers:

- the files, the commits, and the check logs of your own project, also where other people wrote them;
- text that you paste into the chat yourself;
- a web page that an agent loads with a shell command, because the app cannot tell such a command from others.

The bot can take a note from words of strangers. No agent gets that note before you keep it in Memory. The bot itself reads it in later conversations, and that does not count as having read such words.

An agent with full access asks nobody. Give it only to work that you trust.
