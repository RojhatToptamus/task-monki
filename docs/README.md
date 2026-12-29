# Task Monki Documentation

Date: 2026-12-25

This folder is the operating context for Task Monki development. It should help
humans and AI agents understand what is current without reading stale planning
snapshots.

## Public Docs

These docs are safe to keep in the repository because they describe current
behavior and architecture, not private roadmap sequencing.

### Workflow And Evidence

1. `docs/PRODUCT_WORKFLOW.md`
   - Product model, board phases, action rules, and UI priority.
2. `docs/workflows/CHAT.md`
   - Reference for every chat: messages and their states, pauses, agents at once,
     sessions, copies, older versions, branches, and messages between chats. Read
     before changing how messages are sent, held or joined, or how turns start and
     end.
   - `docs/workflows/BOT.md`: what a bot is, its rights, its cards, delivery, and what its chat says.
   - `docs/workflows/BOT_WATCH.md`: what wakes a bot, what the app does in its tasks without a model, and
     what a restart does with both.
3. `docs/workflows/PR_STATUS_CARD_FLOW.md`
   - Current PR Status card behavior, GitHub evidence model, action pauses,
     render matrix, and merge/check completion coupling.
4. `docs/workflows/AGENT_REVIEW_WORKFLOW_LIFECYCLE.md`
   - Authoritative review workflow lifecycle. Read before touching review,
     follow-up, stale-review, or interrupt behavior.
5. `docs/workflows/AGENT_PROGRESS_OVERVIEW.md`
   - Compact Overview, how provider activity becomes what a chat shows, and
     evidence boundaries.
6. `docs/DEV_SEEDING.md`
   - Deterministic local seed data for UI and workflow testing.
7. `docs/PROVIDER_SMOKE_TESTING.md`
   - Live provider/model verification through TaskManagerService in a clean,
     remote-free throwaway Git repository.
8. `docs/testing-strategy/STRATEGY.md`
   - Post-change agent testing workflow, layer boundaries, safety contract,
     and exact usage.

### Architecture

1. `docs/architecture/PERSISTENCE_ARCHITECTURE.md`
   - Current SQLite authority, managed-file and Design Git ownership,
     transactions, startup checks, the schema, starting fresh beside older data,
     backup, restore, and corruption handling.
2. `docs/architecture/CRASH_RECOVERY.md`
   - Application-level startup ordering, authoritative recovery sources, what a
     restart does with messages and lost turns, no-replay rules, process
     ownership, and Git/GitHub adoption.
3. `docs/architecture/OWN_SERVER.md`
   - The host on a person's own Linux server: its start and end, the lines that never
     change, what `ssh` carries, and the app's connection.
4. `docs/architecture/AGENT_RUNTIME_ARCHITECTURE.md`
   - Current multi-runtime registry, durable identity, routing, capability,
     security, recovery, and extension boundaries.
5. `docs/architecture/PROVIDER_RUNTIME_COMPATIBILITY.md`
   - Current support tiers, native and ACP runtime matrix, readiness
     conditions, provider-specific limits, and execution security boundaries.
6. `docs/architecture/PREVIEW_ARCHITECTURE.md`
   - Canonical Preview authority, lifecycle, native/Compose runtime, security,
     ownership, storage, shutdown, and recovery architecture.
7. `docs/architecture/PREVIEW_RECIPE_GENERATION.md`
   - The Preview agent's chat: what is its own, app-owned tools, proposal
     validation, and the exact acceptance boundary.
8. `docs/APP_SERVER_ARCHITECTURE.md`
   - Current Codex App Server integration architecture and responsibility
     boundaries.
9. `docs/architecture/CODEX_PROTOCOL_AND_COUPLING_NOTES.md`
   - Protocol compatibility, generated bindings, and provider-coupling rules.
10. `docs/architecture/ATTACHMENT_LIFECYCLE.md`
   - The three kinds of attached file, composer normalization, durable storage
     and retry rules, delivery to each agent, HTTP/Electron trust boundaries, resource limits,
     portability, cleanup, and deletion semantics.
11. `docs/architecture/MODULE_BOUNDARIES.md`
   - Current module ownership, dependency direction, test placement, and
     domain-specific verification commands for maintainers and agents.

### User And Maintainer Docs

1. `docs/BOTS.md`
   - What a bot does for a person, what it may do, and how to begin.
2. `docs/PREVIEW_GUIDE.md`
   - Public Preview workflow, UI actions, recipe reference, native and Compose
     examples, private inputs, attachments, data effects, and troubleshooting.
3. `docs/INSTALL.md`
   - Install, first start, agents, GitHub and GitLab, updates, data, and removal.
4. `docs/RELEASING.md`
   - Maintainer workflow for trusted cross-platform GitHub Releases.
5. `docs/CUSTOM_AGENT_PROFILES.md`
   - Profile library, assignment, saved instructions, runtime boundaries, and persistence.

### Interface Design

1. Root `DESIGN.md`
   - The rules of the interface, each in one place: size, placement, words, states, color,
     type, lines, motion, accessibility, and the check before a change is done.
2. `docs/design/PARTS.md`
   - Each part of the interface, its properties and their values, written from the code.
3. `docs/design/PAGES.md`
   - What each page shows, in which order, and who holds the next step.
4. `docs/design/THEMES.md`
   - How the themes are made from their seeds, and the floors that they hold.

Window behavior is implemented in `src/electron/main.ts`,
`src/electron/windowChrome.ts`, and `src/renderer/parts/Window.css`. There is no separate
window-chrome design document.

For agent-specific working instructions, start at root `AGENTS.md`.

## Private Or Ignored Docs

Do not publish roadmap, competitive strategy, temporary status handoffs,
generated mockups, screenshots, or broad opportunity lists. Keep those in one
of:

- `docs/private/`
- `docs/plans/`
- an external private workspace

## Documentation rules

- Prefer one current source of truth over many dated phase notes.
- Keep active behavior docs in `docs/workflows/` or `docs/architecture/`.
  Historical research notes should not be used as the current source of truth.
- When code changes alter workflow behavior, update the matching workflow doc in
  the same change.
- If a doc is a mockup export, temporary screenshot bundle, or old phase status,
  remove it once the durable decision has been captured in markdown.
- Do not let provider telemetry docs override Task Monki's local evidence model.

## Core invariants

- Task Monki is authoritative for tasks, workflow phase, worktrees, Git state,
  GitHub delivery, and acceptance.
- Each runtime is authoritative only for its own process, session, turn, item,
  approval, plan, model, settings, and usage events.
- Provider reports are useful context, not verified evidence.
- Git and GitHub evidence must be observed independently by Task Monki.
- An agent review is a check inside the Review phase; requested changes are
  implementation work and belong in In Progress while they run.

## Useful commands

```sh
npm run typecheck
npm run check:architecture
npm run test:focused
npm run test:integration
npm run test:system
npm run test:agent-workflow
npm test
npm run test:renderer:dom
npm run build
npm run check:codex-protocol
git diff --check
```

`npm run test:renderer:dom` mounts focused renderer interactions in JSDOM so
focus, events, effects, and cleanup are verified in addition to static markup.
`npm run test:focused` is the fast behavior loop. Integration and system tests
remain part of `npm test`; their separate commands make cost and ownership
visible without weakening the full gate.
`npm run verify` runs the repository-wide automated verification sequence.

For a safe real-process inner loop after Git, worktree, workflow, or runtime
changes, run `npm run test:agent-workflow`. Add `-- --ui` only when the
renderer itself needs semantic browser inspection; see
`docs/testing-strategy/STRATEGY.md`.
For bounded accumulated-history, concurrent-output, Preview, provider-loss,
and soak evidence, add `-- --stress`; combine `--stress --ui` for semantic
inspection of live concurrent output.

For deterministic UI and workflow testing, start from `npm run dev:seed` and the
generated `.local/task-monki-dev-seed/manifest.json`.

Run targeted tests when iterating, but use the full set above before merging
workflow, storage, protocol, or renderer changes.
