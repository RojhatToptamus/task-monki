# Codex Protocol And Coupling Notes

Date: 2026-12-24

This document defines the current Codex protocol boundary and compatibility
policy.

## Protocol baseline

- Generated stable TypeScript bindings come from Codex CLI `0.180.0`.
- Runtime compatibility constants live in
  `src/core/agent/codex/protocol/metadata.ts`.
- The generated protocol files are source inputs and should stay checked in.
- `npm run check:codex-protocol` verifies the committed generated bindings still
  hash to the pinned metadata value. In `--check` mode it does not execute the
  installed Codex runtime and does not prove local runtime compatibility.

## Compatibility policy

- Resolve a compatible Codex executable before starting App Server instead of
  blindly using the first `codex` on `PATH`.
- `CODEX_PROTOCOL_RUNTIME_VERSION`, the version of the generated bindings, is
  also the oldest Codex that runs. Keep no code for an older one.
- Accept a newer Codex when the required App Server capabilities work.
- Do not depend on experimental fields unless a feature has an explicit runtime
  capability gate and fail-closed behavior.
- Unknown server requests should be routed to an explicit unsupported path,
  not silently accepted as generated request types.

## Runtime probing

Task Monki runs one App Server per connection and probes candidate Codex
executables in this order, for every connection:

1. explicit app configuration (Settings › Agents);
2. `TASK_MONKI_CODEX_BIN`;
3. the person's own runtime: every `codex` on `PATH` in `PATH` order, then known
   locations such as Codex Desktop and the OpenAI Codex VS Code extension;
4. the downloaded Codex (the bindings' version).

When 1 or 2 names a Codex, nothing else is probed: only the named Codex
runs, and one that is missing or incompatible fails rather than falling back to
one found. The first compatible one runs, so none after it is probed.
A Codex found through a link, such as the standalone installer's
`~/.local/bin/codex`, is launched by its real path: Codex's filesystem sandbox
helper runs the path Codex was started by under `sandbox-exec`, which refuses
the link (`execvp() ... Operation not permitted`, Codex 0.160.0).
A restricted turn also reads the Node that its commands find on `PATH`, where a version
manager keeps it in the home (`codexNode`): the version's `bin` and `lib/node_modules`,
never to write, and not its `etc`, where npm can keep a sign-in. A right on a link does
nothing there, so links into the home on `PATH` are given by their real path. Volta, the shims
of asdf and mise, and Homebrew's Node get no such right, so their commands need an
approval. `codexNode.real.test.ts` checks this with the real sandbox.
A provider-inert profile (a deterministic development seed) probes none at all.

A Codex older than the bindings is refused with `RUNTIME_TOO_OLD`, before its App
Server starts. A newer one runs when the methods Task Monki needs work, and is
refused with `RUNTIME_TOO_NEW` only for a method it lacks.

The probe records `--version`, starts `codex app-server --stdio` with a temporary
`CODEX_HOME`, initializes JSON-RPC, and verifies the methods Task Monki uses.
`CODEX_HOME` is admitted by the explicit
`task-monki/codex-environment@v1` contract rather than the portable child
environment, so other runtimes cannot inherit Codex state.
`collaborationMode/list` is among them, because the adapter sends the experimental
`turn/start.collaborationMode` extension for native mid-turn user input and for the
Design instruction profile. The generated `TurnStartParams` does not
declare that field, so the adapter narrows the local extension at the request
boundary instead of editing generated bindings.
Automatic discovery skips an incompatible candidate that appears earlier on
`PATH` instead of failing on it. Explicit configuration is treated as
intentional and must be compatible.
Resolution diagnostics are persisted with the selected App Server instance so
provider debug surfaces can show the selected executable, candidate versions,
rejected candidates, missing methods, and probe failures without presenting them
as normal workflow warnings.

## Coupling boundary

Task Monki should depend on a provider-neutral orchestration model:

- immutable task runtime identity and runtime-scoped provider IDs;
- sessions;
- runs;
- interactions;
- artifacts;
- provider observations;
- verified local evidence.

Codex-specific details should stay in the Codex adapter, protocol codec,
materializer, and raw journal.

Do not spread Codex protocol terms into product workflow decisions unless the
term is part of a provider-neutral Task Monki concept. For example:

- Good: `RunRecord.mode === "REVIEW"` and the local review-gate projection
  (`projection.agentReview` remains provider-neutral).
- Risky: UI decisions based directly on a raw `thread/status/changed` payload.

## Generated bindings

Generated files are intentionally committed because they are part of the
compiled adapter contract. This keeps CI, reviews, and local development from
depending on whatever Codex runtime happens to be installed.

When regenerating:

```sh
npm run generate:codex-protocol
npm run check:codex-protocol
npm test
```

Regeneration should be a focused change. Avoid mixing generated protocol churn
with product behavior changes.

## Provider observations

Provider observations are useful for debugging and UI context, but they do not
replace local evidence.

Examples:

- provider plan;
- model and reasoning settings observed by Codex;
- token usage;
- subagent hierarchy;
- raw item activity.

These should remain labeled as provider-reported or debug-level information
when shown near workflow decisions.

A provider never starts a turn Task Monki did not ask for. Task Monki
does not use Codex thread goals: an idle thread with an active goal starts
Codex's own turn and steers a queued `turn/start` into it. Every
`thread/start` and `thread/resume` sets `features.goals` to false in the
thread's config, and the adapter ignores `thread/goal/updated` and
`thread/goal/cleared`.

## Turns without Codex's own tools

A chat's name and the turns of a bot run without what Codex adds by itself (`codexBareThread.ts`). A bot
needs more than settings:

- Each model of Codex's list brings its own way to call tools. A list with that taken out goes to the App Server
  as `model_catalog_json`. The home of the bots is prepared at each start from the list that the installed Codex prints
  (`codexBotHome.ts`).
- The App Server of the bots has a `CODEX_HOME` of its own for each connection, `<profile>/bot/codex/<connection>`. It holds a link
  to the person's `auth.json`. Codex writes a renewed sign-in through the link, so both stay signed in. A sign-in in the
  system's keychain cannot be linked, and Codex is then not offered for a bot.
- `environments: []` takes the folder away from a thread. It is an experimental field. `thread/resume` does not know it and
  names the folder again, so every `turn/start` carries it.

## Runtime edge cases

The app must handle:

- App Server process exit or loss;
- late protocol errors after terminal server states;
- provider turn ID retargeting;
- missing terminal events after interrupt;
- provider saying there is no active turn while Task Monki still has a running
  local review record.

These cases should end in an explicit local state: completed, failed,
interrupted, canceled, stale, or reconciled. They should not leave the UI stuck
in a permanent running state.
