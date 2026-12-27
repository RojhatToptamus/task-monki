# The Host On A Person's Own Server

Date: 2026-12-27

The host (`createHost`) also runs under plain Node on a Linux server, and is reached through
`ssh`. This document describes that host, its socket and the program that `ssh` runs. The app has
no connection to it yet. Startup, recovery and shutdown inside the host are the same as on the
desktop (`CRASH_RECOVERY.md`).

## The Parts

| Program | What it does |
| --- | --- |
| `src/host/server/relay.ts` | The one program that `ssh` runs. It starts the host where none runs, says one line, and then carries bytes between `ssh` and the host's socket |
| `src/host/server/main.ts` | The host. It belongs to no connection: it goes on when the connection ends, until someone stops it or the machine restarts |
| `src/host/server/door.ts` | The host's socket: the fixed questions, then HTTP/2 |

Both take the data folder as their argument. Only the account can read this folder. It is the
host's profile, with two files beside it: `host.sock`, and `host.log` with at most 1 MiB and one
older file of the same size. A socket's path can have 107 bytes on Linux. The relay refuses a
longer one and says why.

The host opens no network port. Previews listen on `127.0.0.1`, as on the desktop.

## Start

1. The relay connects to the socket. If a host answers, the start is done.
2. If none answers, the relay starts a host in a session of its own and tries again.
3. The host opens its profile, which takes the lease. A host that does not get the lease ends with
   exit code 64, and its relay goes on trying. So two relays that start together get one host.
4. The host asks the person's login shell for its `PATH`, for at most 10 seconds.
5. The host removes the socket file that an earlier host left, and listens. It answers the
   questions from here on.
6. After recovery, it answers `connect`.

A host that cannot start ends with the exit codes of the desktop's host (`HOST_EXIT_CODES`), and
its relay says the reason. The relay waits for at most 2 minutes.

## End

`stop` and `SIGTERM` close the socket and shut the host down as a quit of the desktop app does. After 60
seconds (`HOST_STOP_BUDGET_MS`) the process ends itself.

## The Fixed Lines

A client writes one line to the socket and reads one line of JSON. A later version asks an older
host with these lines, so they never change, and neither does the name `host.sock`. The test
`door.test.ts` compares each byte. Every line ends with `\n`. The client sends nothing more before
the answer.

| Line | Answer | Then |
| --- | --- | --- |
| `version` | `{"version":"0.8.0"}` | The host closes the connection |
| `work` | `{"work":true}` or `{"work":false}` | The host closes the connection |
| `stop` | `{"stopping":true}` | The connection closes when the host has ended |
| `connect 0.8.0` | `{"version":"0.8.0"}` | HTTP/2 if both versions are the same, otherwise the host closes the connection |

`work` is true when a stop would spoil something: a turn runs or asks the person, or a message
would go out by itself. A held message and a running preview do not count.

Any other line, a line of more than 256 bytes, or none within 10 seconds ends the connection.

## The Relay's Line

The relay writes `@@task-monki ` and JSON on a line of its own. A client looks for it, because the
login shell can print text before it.

| Call | Line |
| --- | --- |
| `relay.js <data>` | The host's answer to `connect`, or `{"failed":"<reason>"}` |
| `relay.js <data> version`, `work` or `stop` | The host's answer, or `{"running":false}`. These start no host. `stop` returns when the host has ended |

The reasons are those of the desktop's host, `OTHER_VERSION` with the host's `version`, and
`NO_ANSWER`. A `message` stands beside a reason where one helps.

## HTTP/2

One connection carries all streams, so a large transfer does not hold up a call.

- `POST /host` carries the frames of `src/shared/host/frames.ts`, one JSON value on each line,
  through the same `serveMessagePort` as a window on the desktop. `codec.ts` carries bytes.
- `POST /port/<n>` connects to `127.0.0.1:<n>`. It answers 404 unless a preview runs on that
  port now.
- Any other path answers 404.

A stream that breaks the form ends alone: a line that is no JSON, or one longer than the largest
call. If a client does not read, the host holds at most 8 MiB for it, then closes its stream. The
client opens a new stream and reads again. A read of a task gives the words so far of a running
turn (`AGENT_RUNTIME_ARCHITECTURE.md`), so nothing is missing.

A window on another computer holds a session of the kind `remote`. The dispatcher refuses it the
calls that need the screen of the host's computer (`OperationSpec.needsScreen`): to open or reveal a
file, to open a terminal, and to create a Design.

## Limits

- A program that runs as the same account can use the socket, as it can use the account's other
  files. Codex in its sandbox cannot open it. `door.real.test.ts` proves this with the real program,
  without an account. Run it by hand on Linux with each new Codex.
- The preview runtime needs `lsof` on Linux.
