# Codex Protocol And Coupling Notes

Date: 2026-07-11

This document defines the current Codex protocol boundary and compatibility
policy.

## Protocol baseline

- Generated stable TypeScript bindings come from Codex CLI `0.141.0`.
- Runtime compatibility constants live in
  `src/core/agent/codex/protocol/metadata.ts`.
- The generated protocol files are source inputs and should stay checked in.
- `npm run check:codex-protocol` verifies the committed generated bindings still
  hash to the pinned metadata value. In `--check` mode it does not execute the
  installed Codex runtime and does not prove local runtime compatibility.

## Compatibility policy

- Resolve a compatible Codex executable before starting App Server instead of
  blindly using the first `codex` on `PATH`.
- Reject a runtime only when it cannot launch the required App Server
  integration or lacks required JSON-RPC capabilities.
- Accept newer Codex runtimes by default when the required App Server
  capabilities work.
- Treat `CODEX_PROTOCOL_RUNTIME_VERSION` as the generated binding baseline, not
  a runtime minimum by itself.
- Do not depend on experimental fields unless a feature has an explicit runtime
  capability gate and fail-closed behavior.
- Unknown server requests should be routed to an explicit unsupported path,
  not silently accepted as generated request types.

## Runtime probing

Task Monki runs one App Server per connection and probes candidate Codex
executables in this order, for every connection:

1. explicit app configuration (Settings › Agents);
2. `TASK_MONKI_CODEX_BIN`;
3. the Codex the app bundles (0.141.0, the bindings' version).

When 1 or 2 names a Codex, nothing else is probed: only the named Codex
runs, and one that is missing or incompatible fails rather than falling back to
one found. A connection Task Monki signs in never discovers a Codex. Only the
system connection ("Your Codex login"), which writes the person's own
`~/.codex`, goes on to the person's own runtime where it is found: every `codex`
on `PATH` in `PATH` order, then known locations such as Codex Desktop and the
OpenAI Codex VS Code extension. The first compatible one runs: it is the Codex
the person's terminal runs, which keeps their home, so none after it is probed.
A Codex found through a link, such as the standalone installer's
`~/.local/bin/codex`, is launched by its real path: Codex's filesystem sandbox
helper runs the path Codex was started by under `sandbox-exec`, which refuses
the link (`execvp() ... Operation not permitted`, Codex 0.160.0).
A provider-inert profile (a deterministic development seed) probes none at all.

A Codex newer than the bindings runs when the methods Task Monki calls work. It
is refused only for a method it lacks; where it is newer than the bindings, that
refusal is `RUNTIME_TOO_NEW`.

The probe records `--version`, detects the supported stdio App Server launch
form from `codex app-server --help`, starts the candidate with a temporary
`CODEX_HOME`, initializes JSON-RPC, and verifies the methods Task Monki uses.
`CODEX_HOME` is admitted by the explicit
`task-monki/codex-environment@v1` contract rather than the portable child
environment, so other runtimes cannot inherit Codex state.
The required-method probe asks only for the methods the adapter calls. It also
asks `collaborationMode/list`, as a capability gate, not a requirement: the
adapter sends the experimental `turn/start.collaborationMode` extension, needed
for native mid-turn user input and for the Design and Preview instruction
profiles, only to a Codex whose probe answered it. Without it an implementation
turn runs without native mid-turn questions, and a Design or Preview run is
refused (fail closed). Codex 0.141.0, 0.160.0 and 0.171.0 all answer it and
take the field under `experimentalApi`; the stable generated schema of each
leaves both out. The stable `0.141.0` generated `TurnStartParams` does not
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
