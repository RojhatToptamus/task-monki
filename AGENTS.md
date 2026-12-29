# Agent Guide

This file is the first stop for AI agents working in this repository.

## Project

Task Monki is a local task board for running AI coding work in isolated Git
worktrees. It delegates implementation to first-class agent runtimes while Task
Monki keeps independent evidence for Git, GitHub delivery and its checks,
workflow state, and local acceptance.

## Read Before Editing

- `docs/README.md`
  - Documentation map and docs policy.
- `docs/PRODUCT_WORKFLOW.md`
  - Product phases, action rules, and UI priorities.
- `docs/APP_SERVER_ARCHITECTURE.md`
  - Codex-specific App Server process, protocol, and recovery rules.
- `docs/architecture/AGENT_RUNTIME_ARCHITECTURE.md`
  - Runtime registry, identity, provider capability, routing, and recovery
  rules shared across integrations.
- `docs/architecture/CRASH_RECOVERY.md`
  - Required reading before changing startup, shutdown, external reconciliation,
    delivery recovery, or owned-process behavior.
- `docs/architecture/OWN_SERVER.md`
  - Required reading before changing the host on a server (`src/host/server`), whose
    fixed lines never change, or the app's connection to it (`src/electron/server`).
- `docs/architecture/PERSISTENCE_ARCHITECTURE.md`
  - Required reading before changing SQLite storage, managed files, the
    schema, backup, restore, quarantine, or persistence startup.
- `DESIGN.md`
  - Frontend and design guidance for coherent Task Monki UI changes.
- `docs/workflows/CHAT.md`
  - Required reading before changing how messages are sent, held, or joined, or how
    turns start and end.
- `docs/workflows/BOT.md`
  - Required reading before changing what a bot may do, its cards, its delivery, or what its
    chat says.
- `docs/workflows/BOT_WATCH.md`
  - Required reading before changing what wakes a bot or what the app does by itself in
    the tasks that it leads.
- `docs/workflows/AGENT_REVIEW_WORKFLOW_LIFECYCLE.md`
  - Required reading before changing review, request-changes, stale-review,
    follow-up, or interrupt behavior.
- `docs/workflows/PR_STATUS_CARD_FLOW.md`
  - Required reading before changing PR Status, GitHub delivery evidence, or
    merge/check completion rules.
- `docs/architecture/CODEX_PROTOCOL_AND_COUPLING_NOTES.md`
  - Required reading before changing Codex protocol handling or generated
    bindings.

## Core Invariants

- Task Monki is authoritative for tasks, workflow phase, worktrees, Git state,
  GitHub delivery state and its checks, and acceptance.
- Each agent runtime is authoritative only for its own processes, sessions,
  turns, items, approvals, plans, settings, models, and usage events.
- Provider output is telemetry, not verified evidence.
- Only the checks Task Monki observes itself (Git, GitHub delivery and its
  checks) affect workflow or delivery decisions. Test results an agent reports
  are telemetry (`docs/PRODUCT_WORKFLOW.md`, UI priority).
- A message between chats carries its sender and approves nothing.
- An agent review is a detached quality gate inside the Review phase.
- Requesting review changes starts follow-up implementation work and belongs in
  In Progress until that work finishes.
- Stale review findings may be shown as context, but they must not be treated as
  current actionable verdicts.

## Common Commands

```sh
npm run gate -- --changed
npm run gate
npm run gate -- --exclusive -- <command>
```

`scripts/gate.mjs` defines the local gate. CI runs the same checks in the
background: on macOS, Linux, and Windows what can differ between them, and the
rest once on Linux. Only a release waits for it. If CI fails after a merge,
repair it before the next change.

- By default, run the tests that cover the change, then `npm run gate -- --changed`
  before you open a pull request. It runs Vitest's related
  tests for each suite and the checks whose inputs changed since the merge base
  with `origin/main`. If it cannot tell what a change reaches, it runs the full
  gate and says why.
- Run the full `npm run gate` once, on the final commit, only where a change
  reaches widely shared code (storage, the host layer, shared contracts, the
  build), and once before a release. It runs every check, lists every failure
  with its log under `.local/gate/`, and writes `.local/gate/report.json`.
- Exercise the real app by hand only for a change to what a person sees or does.
- Run every other heavy check, such as a provider smoke test, through
  `npm run gate -- --exclusive -- <command>`. Do not run a full `npm test`
  directly. A machine-wide lock lets only one of these run at a time, because
  two suites on one disk push tests past their time limits.
- A failed gate is not rerun to get green. Find the cause, fix it, then run the
  gate again on the fix. A run marked `INVALID` (the machine slept) judged
  nothing: run it again.
- Copy the summary's `Skipped in …` lines into the pull request's testing
  section: a test file whose every test skipped checked nothing here.
- Each test file works in its own temporary folder and fails if it leaves
  anything there. Make test folders with `testDirectory()` from
  `src/testSupport/testDirectory.ts`.

Single commands, for a targeted look while you work:

```sh
npm run typecheck
npm run check:architecture
npx vitest run <file>
npm run test:renderer:dom -- <file>
npm run check:codex-protocol
```

## Executed Workflow And Seeded UI Testing

- For changes to task workflow, Git/worktree handling, agent orchestration, or
  provider lifecycle, run `npm run test:agent-workflow`. Add `-- --ui` when
  the executed state also needs semantic browser inspection.
- For projected UI states that do not require provider execution, run
  `npm run dev:seed` and use the generated
  `.local/task-monki-dev-seed/manifest.json`.
- Start local development from the generated environment:
  `source .local/task-monki-dev-seed/dev-api.env`, then `npm run dev:host` and
  `npm run dev:renderer`.
- Use stable scenario slugs such as `[seed:delivery-checks-failed]` instead of
  guessing app state or manually clicking through setup.
- If an important state is missing, extend `src/dev/seedData.ts` and
  `src/dev/seedData.integration.test.ts`; do not rely on stale static fixtures or
  hand-edited store JSON.
- Seeded states serve automated checks and states a real run cannot reach in
  reasonable time. Visual and interaction verification of UI work happens on
  real data (`DESIGN.md` §15).

## Development Rules

- Keep edits scoped to the requested behavior.
- Before introducing a patch, understand why the issue happens. Then ask why it
  is happening now, why it did not happen before, and what changed in state,
  data, lifecycle, timing, or dependencies.
- Review nearby code and similar cases elsewhere in the repo before choosing an
  approach. Prefer existing patterns, state transitions, guards, and helper
  APIs over new one-off logic.
- Do not make the first solution "patch until it works." A fix should explain
  the underlying cause, preserve the product invariants, and avoid creating a
  second inconsistent path.
- Do not modify generated protocol files by hand.
- Regenerate protocol bindings only with `npm run generate:codex-protocol`.
- Do not mix protocol regeneration with product behavior changes.
- Keep provider-specific logic inside provider adapters and protocol mapping
  code.
- Keep UI workflow decisions based on Task Monki projections and verified
  evidence, not raw provider events.
- Update docs when behavior or invariants change.
- Do not commit, push, reset, clean, or discard changes unless the user
  explicitly asks. Treat unknown working-tree changes as user-owned.

## Where Code Belongs

- `src/core`
  - Domain logic, storage, projection, orchestration, provider adapters,
    process supervision, Git/test/GitHub services.
- `src/renderer/model`
  - Pure renderer selectors, derived UI state, formatting helpers, and
    testable view-model logic.
- `src/renderer/api/platform`
  - The platform object: what differs between the desktop, the
    browser and development. The only code that reads the desktop's window
    bridges; UI and models import only its types. It has no `kind`.
- `src/renderer/parts`
  - What a page is made of: a closed set (`docs/design/PARTS.md`), and the only
  place that draws. Imports nothing from `src/renderer/ui`.
- `src/renderer/ui`
  - Presentation components and user interactions. Avoid putting workflow
    truth here. `App` is the only root on every platform; offer a feature by
    a capability, host facts, rights and state, never by platform.
- `src/renderer/ui/local`
  - This computer's workspace, mounted only where the platform has This
    computer. Nothing else in `App` calls This computer's host.
- `src/shared`
  - Contracts and types shared by core and renderer. Changes here can affect
    stored data and IPC/API compatibility.
- `docs`
  - Current operational docs only. Private plans, status snapshots, mockups,
    screenshots, and roadmap notes should stay ignored.

## Investigation First

When fixing a bug or changing behavior:

1. Reproduce or identify the observed failure.
2. Trace the source of truth: domain event, stored record, projection, selector,
   UI state, provider event, or local evidence.
3. Compare the current path with similar existing paths.
4. Identify the smallest invariant-preserving fix.
5. Add or update tests that would have caught the issue.
6. Run the relevant verification commands.

Avoid fixes that only hide the symptom in the renderer while leaving storage,
projection, or provider state inconsistent.

## React And Renderer Rules

- Before adding `useEffect`, read the React escape-hatches guidance:
  https://react.dev/learn/escape-hatches
- Treat effects as synchronization with systems outside React, not as the
  default way to derive render data or handle user events.
- If an effect subscribes, starts timers, launches async work, observes DOM, or
  touches external state, it must have clear cleanup or cancellation behavior.
- Prefer derived values, event handlers, reducers, selectors, or explicit state
  transitions over effect-driven state copying.
- Keep expensive filtering, grouping, parsing, and projection work out of hot
  render paths. Use existing selectors or memoization only when it removes real
  repeated work.
- Do not let UI-only state become a second source of truth for task workflow,
  run status, review status, Git state, or delivery state.

## UI implementation and verification

`DESIGN.md` owns visual, copy and interaction rules. Follow its §1 procedure for
every UI change: name the moment, find the shipped pattern, justify each
element, place and size it by §3 and §4, write the fewest words by §5, define
every state and its motion. Reuse the shared components listed in its §10 rather
than building a local variant. Values are tokens (`themes.css`,
`src/renderer/styles/foundation.css`); a literal is a defect, and
`npm run check:themes` rejects literal sizes, weights, radii and layers, the
pointer and not-allowed cursors, generic monospace, middle-dot separators, and
icon sizes outside the set, and any new place outside `src/renderer/parts` that draws for itself
(`DESIGN.md` §10). After a change to a part, run `npm run write:parts` and add its state to the
reference page (`src/dev/parts.tsx`). Theme tokens change only through
`tools/build-themes.mjs` (`docs/design/THEMES.md`).

Before a material UI change, inspect the running workflow and its closest shared
implementations. Compare equivalent content and states across affected screens.
Fix the owning layout or shared component when a defect repeats. Remove
superseded code and styles. Preserve workflow ownership and provider capability
boundaries.

Pass `DESIGN.md` §15, the quality gate, before calling UI work done. Verify in
the desktop app built from this branch, with a fresh `--user-data-dir`, on a
disposable testing repository with real tasks and real agent runs. Never use your
own profile, and never run agents in this repository.
Exercise every affected state, both modes, the minimum and a wide window, at
the app's smallest default zoom, 125%, and measure computed sizes with
`tools/design-audit.js`. Passing tests
and screenshots do not establish interaction quality. Report what ran, what was
seeded or simulated, and what remains unverified.

## Implementation Quality And Performance

- Consider performance, memory, CPU usage, and lifecycle cleanup as part of each
  feature, not as a later cleanup pass.
- Avoid designs that introduce orphaned processes, leaked file descriptors,
  unbounded buffers, unbounded protocol journals in memory, repeated expensive
  recomputation, unnecessary background polling, or main-thread blocking.
- Bound growth for provider items, transcripts, protocol-derived views,
  search/filter results, cached previews, artifacts, and other accumulative
  state.
- Keep long-running or cancelable work tied to explicit lifecycle ownership:
  task, run, session, server instance, request, or component.
- Prefer immutable records and derived projections for workflow state. Do not
  mutate historical provider evidence to make the current UI easier.
- Keep provider telemetry compact in normal UI. Raw protocol detail belongs in
  debug surfaces and artifacts.

## Storage And Schema Rules

- Treat stored contracts as durable. Changes to `src/shared` contracts,
  `SqliteTaskStore`, domain events, run/session records, artifacts, or projections
  need explicit compatibility thinking.
- If stored shape changes, update schema/version intentionally and add tests for
  initialization, loading, repair, or rejection behavior.
- Do not silently reinterpret old data unless there is a tested repair or
  migration path.
- Keep raw provider protocol data separate from normalized Task Monki records
  and projections.
- Projection changes must preserve the core invariants: Task Monki owns
  workflow and evidence; provider state is telemetry.

## Testing Rules

### Permanent Coverage Threshold

- Every permanent test must answer: **What meaningful regression would this
  catch?** If the answer is weak, do not add the test. Remove, merge, or rewrite
  existing tests that cannot answer it convincingly.
- Tests should protect meaningful product behavior, durable contracts, security
  or authority boundaries, accessibility behavior, realistic failure and
  recovery modes, or regressions whose cause could plausibly return.
- Do not add a test merely because a request was implemented, an AI agent made a
  change, the test count decreased, or coverage moved. Test count and coverage
  percentage are diagnostic inputs, not product goals.
- Do not mirror the current implementation. Prefer public results,
  authoritative domain state, and user-visible behavior over private methods,
  internal branches, DOM nesting, CSS classes, or incidental copy.
- Superficial changes do not automatically deserve permanent automation. For
  example, changing a button to red does not justify a test for its exact color
  unless that color is a demonstrated product, accessibility, or maintained
  visual-regression contract.
- Choose the correct verification method. A behavior may belong in a focused,
  integration, system, mounted-DOM, seeded-browser, packaged, static, snapshot,
  or visual check. It may also require no permanent automated test.

### Placement And Ownership

- Keep focused tests beside the production module that owns the behavior. This
  co-location is intentional: it makes ownership and duplication visible and
  avoids a parallel top-level `tests/` tree that merely mirrors `src`.
- Create a separate test area only when an independent package, runtime, or
  harness genuinely owns it. Do not move tests solely to make production
  directories look test-free.
- Put pure domain coverage beside its owner in `src/core`; put renderer-only
  state matrices and selectors in `src/renderer/model`; keep React semantic
  presentation tests beside components in `src/renderer/ui`.
- Name long-running resource-heavy, listener, process-lifecycle, or
  multi-service suites `*.integration.test.ts`. Name executed workflow wrappers
  `*.system.test.ts`, mounted renderer suites `*.dom.test.tsx`, and opt-in live
  runtime checks `*.real.test.ts`.
- Keep `src/testSupport` limited to shared typed fixtures, builders, and
  lifecycle-owning harnesses. It is not a dumping ground for unrelated tests or
  a second application framework.
- Keep script tests beside the scripts they verify. Name every test file for its
  behavior or responsibility, not a task number, phase, or implementation
  request.

### Test Design

- Write tests to discover real issues in the app, not tests shaped only to pass
  the current implementation.
- Cover realistic workflows, edge cases, failure paths, regressions, and
  cross-component behavior when those risks are material.
- A passing suite is insufficient when it does not exercise the risky behavior
  introduced or changed by a feature.
- Before adding a test, check whether an existing test already protects the
  behavior and whether several narrow examples should become one stronger
  behavioral scenario.
- Regression tests should fail on the old bug and explain the invariant in the
  test name. Preserve workflow transitions, provider reconciliation, review
  lifecycle, stale-review handling, interruption, settings persistence,
  Git/test evidence projection, and request/approval coverage when those are the
  actual risks being changed.
- For React behavior, prefer model or selector seams for state matrices, focused
  semantic component coverage, and mounted DOM/browser verification for events,
  focus, effects, and layout-dependent interactions.
- For provider behavior, cover stale IDs, ambiguous delivery, missing terminal
  events, process loss, and local reconciliation when the changed path can
  realistically encounter them.

## Completion Report

- Summarize what changed and why.
- List the tests or verification commands that ran.
- Call out anything not verified.
- Do not claim a behavior is fixed unless it was exercised by tests, manual
  verification, or a clearly explained code-path check.

## Docs Policy

Tracked docs should explain current behavior and architecture. Keep private
strategy, future opportunity lists, phase snapshots, generated mockups,
screenshots, and status handoffs out of git. Use `docs/private/`,
`docs/plans/`, or an external private workspace for that material.

## Pull Request Copy

### Source of truth

- Read the complete diff against the PR base.
- Use test output from the current branch.
- Describe the final behavior and implementation.
- Treat task messages and agent reports as private work context.
- Make sure that every claim matches the diff or test evidence.
- Do not invent results, causes, support claims, or limitations.

### Do not narrate the work history

Describe the final change. Do not describe the conversation that produced it.

Do not include:

- user instructions or quoted prompts
- internal reasoning
- abandoned implementations
- trial-and-error steps
- reviewer conversations
- requests that later changed
- comparisons with ideas that never entered the base branch
- statements such as “changed from X to Y” when X was only a proposal

Mention previous behavior only when it exists in the base branch and explains:

- a user-visible problem
- a migration
- a compatibility change
- a security boundary
- a remaining limitation

Write:

- Routes Design questions through ACP form elicitation.
- Keeps model selection stable while a provider catalog loads.

Do not write:

- Replaces the first transcript-based approach with ACP forms.
- Uses live capabilities instead of the allowlist requested earlier.
- Does not use the previous proposed architecture.

### Title

- Use sentence case.
- Use an imperative verb.
- State the main result.
- Keep the title under 72 characters when practical.
- Do not use marketing words.
- Do not add a commit prefix unless the repository adopts that format.

### Writing style

- Use active, present-tense language.
- Keep the tone direct and technical.
- Start with the result.
- Use one fact per bullet.
- Use backticks for identifiers, commands, routes, flags, and paths.
- Do not start with “This pull request introduces.”
- Do not repeat the title.
- Do not list every changed file.
- Replace vague claims with exact behavior.

Avoid words such as:

- comprehensive
- robust
- powerful
- enhanced
- seamless
- flexible
- scalable
- future-proof
- production-ready

### Required content

Include only sections that contain useful information.

#### summary

Write one sentence that states the change and its main effect.

#### changes

Use two to six bullets.

Mention important changes to:

- user-visible behavior
- runtime ownership
- persistence
- provider capabilities
- cancellation and recovery
- security boundaries
- APIs and IPC contracts

Explicitly name new:

- environment variables
- command-line flags
- API routes
- database migrations
- permissions
- settings
- UI controls

#### why

State the verified product problem or technical cause.

Omit this section when the summary already explains the reason.

#### testing

List the exact checks that ran and their results.

Do not write “all tests pass” without exact evidence.

If an important check did not run, state that fact and give the reason.

#### limitations

Include only real limits that affect users, reviewers, or the release decision.

Do not include speculative risks or future ideas.

#### out of scope

Use this optional section only when a nearby feature can cause reviewer confusion.

### File references

- Use repository paths in `code` by default.
- Link a file only when the link helps the reviewer.
- Link to the PR head branch or a commit from the PR.
- Do not link to the default branch.
- Do not use `diffhunk://` links.
- Do not add unstable line anchors.
- Reference no more than three files unless more links are necessary.

### Length

- Keep a small fix under approximately 200 words.
- Add detail only for migrations, security, recovery, or large product changes.
- Prefer an accurate summary over a file-by-file inventory.

### PR body template

```markdown
## summary

One sentence that states the final change and its main effect.

## changes

- Concrete product or code change.
- Concrete lifecycle, storage, API, or UI change.
- Important setting, route, flag, migration, or permission change.

## why

- Verified problem or root cause.

## testing

- `exact command` — result
- Packaged or manual scenario — result

## limitations

- Real remaining limitation.
```
