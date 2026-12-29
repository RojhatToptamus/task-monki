# Module Boundaries And Verification

This document is the maintainer map for deciding where Task Monki code belongs.
It describes the current dependency direction and the checks that protect it;
it is not a proposal for a generic layered framework.

## Dependency Direction

Production dependencies point inward toward durable contracts and domain
behavior:

```text
Desktop host entry ─┬─> Host ─> Core ─> Shared contracts
Dev launcher ───────┘
Electron shell ───────────────────────> Shared contracts
Renderer UI ─> Renderer model ────────> Shared contracts
        └────> Renderer API ──────────> Shared contracts
main.tsx ─> Renderer platform (api/platform) ─> Renderer API
```

- `src/shared` contains durable contracts and cross-process value types. It
  cannot import application, provider, storage, host, or renderer code.
- `src/core` owns domain behavior, persistence, projections, orchestration,
  provider adapters, and local evidence. It can import `src/shared`, but not
  renderer or host modules.
- `src/renderer/model` contains pure selectors, formatting, and view models. It
  cannot import React UI, renderer transport adapters, or core services.
- `src/renderer/api` implements the host client: one call per catalogue
  operation over This computer's port or the development host's HTTP route. It
  cannot import UI or view-model code. `hostClient.ts` builds nothing at
  import.
- `src/renderer/api/platform` holds the platform object: `platform.ts`
  is its type; `desktop.ts`, `web.ts` and `development.ts` build one each, and
  `load.ts` picks one for the page and imports only that module. It holds what
  differs between platforms: This computer's host and engine (`local`), the
  machine's pickers and clipboard (`native`), the desktop's window and Design
  canvas, saved views and appearance (`views`, `preferences`), and the task a
  link names. It has no `kind`. The Team screens are not offered in this build.
  These are the only files that read the desktop's window bridges (`taskMonkiDesktop`,
  `designCanvas`, `taskManagerShell`): only their `DesktopWindow` type declares
  them, so the global `Window` has none. `main.tsx` is the only file that builds a platform (test kits build
  one for a test). This computer's saved views come with the board its
  workspace reads; nothing reads them apart.
- `src/shared/host/operations` is the operation catalogue: each
  operation's kind, access class, input limit and parser, and the
  `HostOperations` type every client and host is checked against. An operation's
  `remote` part, `hubLink.ts`, `clientLink.ts` and `src/shared/collab` are what
  the Team screens read.
- `src/renderer/parts` draws everything that a page is made of: a closed set
  (`docs/design/PARTS.md`), each part with its stylesheet. It may use the renderer
  model, the words of a host's failure (`hostTransports.ts`) and shared contracts, never the
  UI that uses it. What the app adds to a part comes through a context, such as
  `FailureStep`.
- `src/renderer/ui` owns React presentation and interactions. It may use the parts, the
  renderer model and API, and only the types of `src/renderer/api/platform`.
  It reaches a host only through the client `HostContext` provides
  (`useHost()`), never core, Electron, or a transport; `HostContext` has no
  default, so a part rendered without a host fails at once. `App` is the only
  root, on every platform: `main.tsx` mounts it with the platform inside
  `AppProviders`. Every task opens in
  `TaskPage` with `(hostId, taskId)`; its actions live beside it
  (`useTaskActions`), bound to that host's client, and reach the app only
  through `onEffect`. One function, `boardTasks`, builds the board. Every chat uses the
  parts in `src/renderer/ui/chat`; a page gives them a `ChatHost`,
  which `chatHostBinding.ts` makes.
  Availability comes from a capability being present, host facts, the
  person's rights and the task's state, never from which platform shows it.
- `src/renderer/ui/local` is This computer's workspace (`LocalWorkspaceRoot`),
  in its own chunk that `LocalWorkspaceLoader` loads only when the platform
  has `local`: its board snapshot, settings,
  runtimes and tools, software updates and first launch, repositories,
  Chats, Designs and Previews, and its engine's screen. It gives `App` its
  parts (rail items, pages, settings sections, New task's This computer part,
  dialogs), each against This computer's host, and the `LocalWorkspaceContext`
  a task's page on This computer reads; the loader renders the frame in one
  place, with stand-in parts while the chunk loads. The app's navigation is
  one object for the page's life, and the frame builds what shows from where
  the person is (the page, the rail's active item), so one change is one
  render of the frame. The workspace closes a task of This computer's that
  its board no longer lists, as each board arrives. The rest of `App` (the rail,
  navigation, frame, lists, New task and the task page) never calls This
  computer's host. While its engine is not ready, the engine's screen stands
  in for This computer's parts only (its pages, a task's page on it, its
  settings, Appearance and saved-view edits; its cards keep no menu or
  answer).
- `src/host` is the one host module. `createHost` is the only place that
  builds `TaskManagerService`; it opens persistence, configures the owned
  process launcher from explicit executables, and serves operations through
  `HostDispatcher`. It can import `src/core` and `src/shared`, never Electron.
  `src/host/desktop/main.ts` is This computer's host entry in Electron's utility
  process; `src/dev` composes the same module.
- `src/electron` is the shell: windows and renderer trust, dialogs, clipboard,
  updates, the Design canvas view, the host supervisor
  and the native services the host calls back into. It can import only
  `src/electron` and `src/shared`; it reaches the host through main's own
  MessagePort client.
- `src/dev` is a launcher. It composes the host and keeps its own trust
  boundary: the dev HTTP route's origin, token and request gates.
- `src/testSupport` is test-only. Production modules must never import it.

`npm run check:architecture` enforces these directions and rejects file-level
cycles in hand-written production source. It also keeps the desktop's window
bridges inside `src/renderer/api/platform/` (backing up the `DesktopWindow`
type, which nothing outside the folder may import), and lets nothing but
`main.tsx` and test kits import values from there, directly, through a
re-export, or by a computed dynamic import. Generated Codex protocol bindings are
excluded because their layout is owned by the pinned generator; the handwritten
codec and adapter boundary remains checked. Provider implementations are also
kept independent: the Codex and ACP adapters cannot import one another.
The same holds for Git hosts: only `src/core/github` and `src/core/gitlab`
name their provider, and the Git host layer in `src/core/githost` names none.
The files outside them that import an adapter are listed in the script, each with
its reason. The check also names a file in `src/core` that the app does not reach.

## Responsibility Map

| Concern | Owner | Notes |
| --- | --- | --- |
| Durable task, run, evidence, and workflow truth | `src/core` | Provider output is telemetry until independently verified. |
| Chats: messages, turns, copies, versions, exchanges | `src/core/chat`, with the pure rules in `src/shared/chat.ts` | The one place that decides when a message goes out. The renderer shows its causes. A provider adapter knows sessions and turns, never a chat's order or pauses. |
| Provider process/session/turn protocol | `src/core/agent/<provider>` | Keep provider-specific rules local; do not introduce a common adapter base merely to align file shapes. |
| Application persistence composition | `src/core/storage/sqlite/ApplicationPersistence.ts` | One profile lease, SQLite connection, managed-file owner, and backup/recovery boundary. |
| Provider composition | `src/core/app/AgentRuntimeComposition.ts` | Wires built-in adapters and scoped routers; provider protocol behavior stays in each adapter. |
| GitHub and GitLab work | `src/core/remote` (identity, objects-only fetch, delivery boundary), `src/core/github`, `src/core/gitlab` | Platforms own their records; each is reached only through its API with a lent token (`GitHubApi`, `GitLabApi`). Remote text is untrusted and reaches agents only as a quoted snapshot. |
| Git host credentials | `src/core/githost`, `src/core/git/gitHostCredentials.ts` | Every host gets a token only from a `GitHostLender`, for one operation (`GitHostOperation`), and releases it when that operation ends (`withGitHostLoan`, the only opener of a scope). This computer's lender asks Electron main, which holds the person's links (`src/host/desktop/desktopGitHostLender.ts`, `src/electron/gitHostLinks.ts`). Git outside a loan has no credential. |
| Browser for the pages of Designs and tasks | `src/core/browser` | Owns the browser's process, what each owner can do on a page, and the proxy that limits what it reaches. It knows no Design, task or bot. |
| Application preview runtime | Previewhost, embedded by `src/core/preview/ApplicationPreviewService.ts` | Owns configuration validation, processes, routing, data, and secrets. Task Monki owns worktree selection and user consent. |
| Cross-process contracts | `src/shared` | Treat stored and transport shapes as durable. |
| Derived UI state | `src/renderer/model` | Pure and directly testable; never a second workflow source of truth. |
| What a page is made of | `src/renderer/parts` | The one place that draws. Each part has its rules in the stylesheet beside it. |
| React composition and local interaction state | `src/renderer/ui` | Split by a meaningful user-facing feature or lifecycle owner, not by element count. |
| Renderer styling | `src/renderer/styles.css`, `src/renderer/parts/*.css`, `src/renderer/styles/*` | The root file defines the import order. Feature files preserve that cascade; move selectors with their responsive and accessibility rules intact. |
| Host composition and operation dispatch | `src/host` | The pipeline: look up, size, parse, authorize (`src/host/policy.ts`), admit by host state, run; bounded attachment handling; event projection per session. |
| Electron shell, host supervision and native services | `src/electron` | Retain sender validation; hand a host port only to the trusted main frame. |
| Browser development HTTP/SSE route | `src/dev` | Retain origin, token, request-size, timeout, and concurrency gates. |

## Test Placement

- Keep focused tests beside the production module they exercise. Bounded local
  filesystem or process use may remain focused when it keeps fast, isolated
  feedback. Name long-running resource-heavy, listener, process-lifecycle, or
  multi-service suites `*.integration.test.ts`, and executed end-to-end workflow
  wrappers `*.system.test.ts`.
- Use `src/testSupport` for typed fixtures that model shared domain records or a
  complete cross-service scenario. Avoid untyped object literals for durable
  records when a shared builder already exists.
- Use renderer model tests for state matrices and small SSR component tests for
  meaningful presentation seams. Use the mounted renderer test target for
  behavior that depends on state updates, focus, events, or effects. Use seeded
  UI and browser inspection for layout, responsive behavior, visual hierarchy,
  and theme appearance.
- Name test files for behavior or responsibility. Historical phase numbers do
  not communicate the invariant being protected.

### Permanent coverage threshold

Every permanent test must identify the meaningful regression it prevents.
Good reasons include a product workflow, a durable data or API contract, a
security or authority boundary, accessibility behavior, a realistic failure or
recovery path, and a bug whose cause could plausibly return.

Do not add a test only because a change was requested or because coverage
decreased. Exact colors, spacing, widths, glyphs, CSS classes, DOM nesting,
incidental copy, private method calls, and duplicate projections are not stable
contracts by default. Cover them only when they carry a demonstrated product,
accessibility, protocol, or security requirement. Otherwise use visual review,
an existing generator/static check, or no permanent automated test.

Before adding coverage, ask in order:

1. Which user-visible behavior or system invariant could regress?
2. Which layer owns that behavior?
3. Does an existing test already protect it?
4. Can one broader scenario replace several narrow examples?
5. Is an automated test the right tool, or is a static, integration, system,
   seeded-browser, packaged, or manual check more truthful?

Tests should assert the public result or authoritative domain state. A test
that blocks safe refactoring without detecting a meaningful failure should be
rewritten, merged, or removed.

## Verification Commands

Choose the smallest relevant command while iterating, then run the broader
checks required by the changed boundary:

```sh
npm run test:focused
npm run test:integration
npm run test:system
npm run check:architecture
npm run test:renderer
npm run test:renderer:dom
npm run test:core
npm run test:storage
npm run test:agent
npm run test:transport
npm run typecheck
npm test
npm run build
npm run check:codex-protocol
git diff --check
```

- `test:focused` omits resource-backed integration and executed-system files
  for a fast local feedback loop.
- `test:integration` runs the slower resource-heavy, listener,
  process-lifecycle, and service-composition suites.
- `test:system` runs checked-in executed workflow wrappers.
- `npm test` remains the aggregate authority and includes all three lanes.

Do not add a heuristic affected-test selector. Explicit domain commands are
predictable for humans, local agents, and CI, and the full suite remains the
authority for cross-domain changes.

CI and release jobs run the architecture and mounted-renderer checks in
addition to the full Node suite so local agent guidance and delivery gates stay
aligned.
