# Contributing to Task Monki

To report a vulnerability, follow the [security policy](SECURITY.md). Do not open a public issue for it.

## Build and run

You need Git, npm, and Node.js 22.23 or newer.

```sh
git clone https://github.com/RojhatToptamus/task-monki.git
cd task-monki
npm ci
```

On macOS, also download the browser that Design uses. The app does not start without it:

```sh
npm run prepare:design-browser-runtime
```

Then start the app with its own data folder:

```sh
npm start -- --user-data-dir="$PWD/.local/profile"
```

`npm start` builds and opens the desktop app. Without `--user-data-dir`, it uses the same data as an installed Task Monki.

To work on the interface with sample tasks and no coding agent, use the [development seed](docs/DEV_SEEDING.md).

## Check your change

While you work, run the fast tests:

```sh
npm run test:focused
```

If you change tasks, Git worktrees, or agent runs, also run the workflow test. It uses a temporary repository and a simulated agent:

```sh
npm run test:agent-workflow
```

Before you open a pull request, run all checks:

```sh
npm run verify
git diff --check
```

CI tests and packages the app on macOS, Linux, and Windows.

## Where code belongs

- `src/core`: tasks, storage, Git, agents, and other domain logic.
- `src/shared`: types that the other parts share.
- `src/renderer`: the interface.
- `src/electron`: the desktop app around the core and the interface.
- `src/dev`: development servers and test tools.

Keep a test beside the code that it covers. [Module boundaries](docs/architecture/MODULE_BOUNDARIES.md) has the full rules. For interface changes, also read [DESIGN.md](DESIGN.md).

## Pull requests

Keep a pull request small and limit it to one topic. Say what changes and which checks you ran. [AGENTS.md](AGENTS.md) has the rules for code, tests, and pull request text.

Never commit keys, tokens, or private data.

## License

Task Monki uses the [MIT License](LICENSE). By contributing, you agree that your contribution is under the same license.
