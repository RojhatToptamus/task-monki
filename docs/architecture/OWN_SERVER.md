# The Host On A Person's Own Server

Date: 2026-12-27

The host (`createHost`) also runs under plain Node on a Linux server, and is reached through
`ssh`. This document describes that host, its socket, the program that `ssh` runs, and the app's
connection to it. A person adds a server in Settings, Servers. Startup, recovery and shutdown inside
the host are the same as on the desktop (`CRASH_RECOVERY.md`).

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

`stop`, `SIGTERM` and the removal of its data folder close the socket and shut the host down as a quit of the desktop app does. After 60
seconds (`HOST_STOP_BUDGET_MS`) the process ends itself.

## The Fixed Lines

A client writes one line to the socket and reads one line of JSON. A later version asks an older
host with these lines, so they never change, and neither does the name `host.sock`. The test
`door.test.ts` compares each byte. Every line ends with `\n`. The client sends nothing more before
the answer.

| Line | Answer | Then |
| --- | --- | --- |
| `version` | `{"version":"0.9.1"}` | The host closes the connection |
| `work` | `{"work":true}` or `{"work":false}` | The host closes the connection |
| `stop` | `{"stopping":true}` | The connection closes when the host has ended |
| `connect 0.9.1` | `{"version":"0.9.1"}` | HTTP/2 if both versions are the same, otherwise the host closes the connection |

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

The reasons are those of the desktop's host, `OTHER_VERSION` with the host's `version`,
`ENDS_AT_LOGOUT` and `NO_ANSWER`. A `message` stands beside a reason where one helps.

## HTTP/2

One connection carries all streams, so a large transfer does not hold up a call.

- `POST /host` carries the frames of `src/shared/host/frames.ts`, one JSON value on each line,
  through the same `serveMessagePort` as a window on the desktop. `codec.ts` carries bytes.
- `POST /port/<n>` connects to `127.0.0.1:<n>`. It answers 404 unless a preview runs on that
  port, or a sign-in waits there for the person's browser.
- `POST /step/<operation>/<task>` is a step on GitHub (below). The host keeps the stream for that call.
- Any other path answers 404.

A stream that breaks the form ends alone: a line that is no JSON, or one longer than the largest
call. If a client does not read, the host holds at most 8 MiB for it, then closes its stream. The
client opens a new stream and reads again. A read of a task gives the words so far of a running
turn (`AGENT_RUNTIME_ARCHITECTURE.md`), so nothing is missing.

A window on another computer holds a session of the kind `remote`. The dispatcher refuses it the
calls that need the screen of the host's computer (`OperationSpec.needsScreen`): to open or reveal a
file, to open a terminal, and to create a Design.

## The App's Connection

`ServerLink` (`src/electron/server`) stands for main where `HostSupervisor` stands for this
computer's host: main asks one of them for its state and for a page's port. This computer's host
goes on beside a server's.

One connection is one `ssh` process with one HTTP/2 connection on its input and output, and one
stream for each page. Main splits the stream into lines, holds the size limit, and passes each
line on unread. The page decodes it where it takes its port (`createMessagePortHostTransport`).
So the words of a server are read in the page's sandbox alone. A server can ask main for one thing
only: GitHub, in a step that the page opened.

### A Server That Ends Programs At Logout

systemd can end all programs of a login with it (`KillUserProcesses`), also those in a session of
their own. The relay reads this setting before it starts a host. The host then starts in a scope of
the account's own service manager (`systemd-run --user --scope`). That manager outlives the login
only where the account may linger, so without that the relay answers `ENDS_AT_LOGOUT`, and the page
names the command, `loginctl enable-linger`. Neither of the two is enough alone.

### Which Computer Shows

Main keeps the servers that the person added, and the one that shows, in `servers.json` of the
profile (`ServerList`). The app starts on the same computer again. A name must be one that
`isServerName` takes, also from a file that somebody changed. The page can show only a server that is
in the list.

A menu at the foot of the rail names the computer on every page as soon as there is a server, and so does
the window's title. A change of the computer first writes the drafts that wait for a pause, and then
waits up to 3 seconds for steps without an answer (`settled`). The line would cut them. If the host
could not take the drafts, the person decides whether to leave without them. No other place keeps them.

There are two ways to remove a server, both in its row's menu. "Remove from this app" takes it off the
list, and the page drops what it kept of it. The host goes on. "Delete from server" is only there for
the server that shows, because its dialog counts what goes (`ServerLink.uninstall`): the app lets go of
its line, stops the host, and deletes `~/.task-monki/server` with the program and all data. If one of
these fails, the app connects again. Projects, branches and the worktrees in
`~/.task-monki/worktrees` stay.

This computer's host goes on beside a server's. Main asks it for the appearance and for the program
of a server, and waits while it starts.

### What The Page Knows

The page of a server is the same page. Main opens it anew when the person changes the computer, so
nothing of the other host stays in it. Main tells it the server's name before its first frame
(`TaskMonkiDesktopBridge.server`, asked once as the preload runs). `HostFacts` then has that name and `server`, and each text takes
the name from there (`hostWords`).

- The person has the same rights on a server as here, so its host is of the kind `local`.
- The platform leaves out what a server does not have: Designs, keys, GitLab and updates. The GitHub
  row is this computer's.
  Nothing opens a file or a folder in a program, because it is not here. A path can be copied.
- A folder is added by its path. `~` is the home on the server.
- The appearance is this computer's on every page: main reads and changes it there.
- Views, the draft of a new chat and its repository belong to one computer. A server's have its name
  in their key (`keptBy`). A task's drafts are in its host's data.

### `ssh`

The app runs the person's own `ssh` with the name that they use for the server. Their addresses,
keys, jumps and proxies stay in force. The app sets options (`ssh.ts`) that switch off all that a
configuration can add: forwarded ports, agent and display, commands on either side, a terminal, a
shared connection, and a start without input. The app never touches the check of the host's key. A
server's name has letters, digits and `. _ @ : -` only, and does not begin with `-`.

`BatchMode` cannot ask for a password or a second factor. A connection needs a key without a
question, or an agent that holds the key. `ssh <name>` in a terminal shows whether it works.

### Installation And Update

The program and its data are in `~/.task-monki/server` of the account: a folder for each version,
and `data`. The installation needs no other rights and no program of the server except `sh`, `tar`,
`gzip` and GNU `coreutils`. The server needs no way to the internet for it.

1. The app starts the relay of its own version there. Where that version is missing, the server
   names its system instead. The host runs on Linux with glibc 2.28 or newer, on x64 and arm64.
2. This computer's host builds the program (`ServerProgram`): the app's own files, and Node and the
   native library for the server's processor. It downloads those two once and compares them with the
   hashes in `programs.json`.
3. Main sends the archive over `ssh` and removes it here. The server unpacks it into a folder of
   another name, puts it on the disk (`sync -f`) and renames that folder. So a version is there whole
   or not at all, also after a broken line, a full disk, a power cut or two apps at once.
4. A host of an older version ends once it has no work, and the new one takes its place on the same
   data. While it works, the app waits and asks again every 30 seconds. The person can stop that work
   (`restartHost({ stopWork: true })`). A newer host stays, and the app asks to be updated.
5. When the host of the new version answers, its relay removes the folders of older versions.
6. A program that is there but damaged is installed once more by itself. It is damaged where `ssh`
   reached the server and the relay ended without its line (any exit code but `ssh`'s 255), or where
   the relay says `DAMAGED`: the host's program ended by itself without a reason of its own. The new
   folder takes the place of the damaged one whole. `data` is not touched, and a host that still runs
   goes on. If the new program ends in the same way, the state is `INSTALL`, with its last words.

An update that changes the stored data follows `PERSISTENCE_ARCHITECTURE.md`, as on this computer.

### States

| What happens | State | What follows |
| --- | --- | --- |
| The first connection | `starting` | `ready` once the host speaks HTTP/2 |
| An installation | `starting`, `installing` in percent | The first connection again |
| The line breaks, or the host ends | `restarting` | A new try at once, then after 1, 2, 5, 10 and each 30 seconds. The first pause returns after a line that held for 30 seconds |
| No server answers for 30 seconds | `stopped`, `AWAY` | The tries go on. "Connect now" makes the next one at once |
| An older host works | `stopped`, `WORK` | The question again every 30 seconds, then the update |
| The computer wakes | `ready` | A ping. Without an answer in 3 seconds the line is given up. `ssh` itself needs up to 20 seconds |
| `SIGN_IN`, `KEY_UNKNOWN`, `KEY_CHANGED`, `SSH`, `SYSTEM`, `DOWNLOAD`, `DISK_FULL`, `INSTALL`, `LOGOUT`, `APP_OLDER`, `HOST` | `stopped` | Nothing by itself. The page says the person's step (`localEngine.ts`) |

The page's transport keeps a break of up to 2 seconds out of the page, which stands as it was. A step
that the person takes in that time waits and is sent once on the next line. After the 2 seconds it
fails and says that nothing was sent.

### Previews And Sign-Ins

A preview runs on the server and opens in this computer's browser. A press in a server's page opens
its address with `window.open`, and main decides (`setWindowOpenHandler`, `ports.ts`):

- The address is `http` on `127.0.0.1`, `localhost` or a name under `.localhost`, with a port from
  1024. Or it is the page of a ChatGPT sign-in, which returns to port 1455 of the computer that runs
  it.
- The person pressed a mouse button or a key in the window in the last 10 seconds. One press opens
  one port at most. The server names the address, so its word alone opens nothing.
- That server's page shows. Turning away from it ends the connection and its ports.

`npm run verify:own-server` proves these rules in the built app: it starts a preview on a server of its
own and presses the app's Open. Both are on one machine, where the preview holds the port already, so
the page in the browser is a check by hand with a second machine.

This computer then listens on `127.0.0.1` under the same number, because a preview's own links hold
it. Each connection is a stream of `POST /port/<n>`. The listener closes when the server refuses a
stream, or when the line ends; the next press opens it again. If another program has the port, the
person reads that and nothing opens.

A preview of a server has the same name in the browser as a preview of this computer. So both share
what the browser keeps for `localhost` and `127.0.0.1`, cookies too: a page of the server can read a
cookie that a local preview left there, as two local previews can.

### An Answer That Was Lost

The app sends no call again by itself. When a line breaks, each open read fails with
`HOST_OFFLINE`, and each open step with `CONNECTION_LOST` and a sentence that it can have been done. On the next line the page reads everything again and shows what the server did.

- A message and a new task have an id that the page makes. If the person presses the step again, the
  page sends the same id, and the host returns what it stored the first time.
- Any other step shows its result in what the page reads: a branch, a commit, a stopped turn, a
  setting. The person decides whether to press it again.
- What the server started for an agent or a Git host follows its own rules (`CRASH_RECOVERY.md`,
  `docs/workflows/CHAT.md`): a message whose delivery is not known stays "Perhaps not received".

## GitHub

A server holds no GitHub access: no token in a file, an argument, an environment or a log. This
computer lends it a stream for each step, and does itself what the server asks for on that stream.

1. The page tells main which call it makes next (`callWithSteps`). Main opens `/step/<operation>/<task>`
   and answers. Then the page makes its call, and main closes the stream when the call has its answer.
2. The host takes the stream for that call (`ServerGitHub`), only one of the connection that the call came
   on. So with two apps at one server, each lends only to its own calls.
3. The stream carries HTTP/2 in the other direction. The host asks first whether it can use the
   repository. Main looks at the person's yes in `servers.json`, one for each repository of a server.
4. For the length of the call, the shipped Git commands go to an address on `127.0.0.1` with a random
   pass, which they get as a token on the desktop: on descriptor 3. The pass keeps out other accounts of that
   machine.
5. Main makes a request of its own of each one: a fixed address, four of the headers, and the access.

| Operation (`SERVER_STEPS`) | What it may do |
| --- | --- |
| `createPullRequest` | Read, push, open the pull request |
| `refreshGitHub`, `readPullRequestCheckLogs`, `mergePullRequestUpdate` | Read |
| `inspectDesignRepository`, `inspectWorktreePreparation` | Read the branches for a new task's base. Without access they show what the server holds |
| `getGitHubRepository` | Read the repository that the person typed, which is their yes to it |
| All others that need GitHub on the desktop | Not there. The card leads to the pull request on GitHub, and New task has no issues or pull requests |

Main holds these rules, because an agent on the server is a possible attacker:

- A push has one command, for `refs/heads/task-monki/task-<8 characters>-…` of the task in the page's call.
  Main reads the commands before a byte goes on (`pushedRef`). It refuses a second command, a tag, another
  branch, a deletion, a signed push, push options and a compressed push. It takes the lines of a shallow
  repository, and the empty list that Git sends before a push of more than 1 MB. A compressed fetch goes on
  as it is.
- Of GitHub's API there are five fixed questions (`stepDelivery`): about the repository, the open pull request of
  the branch, a new one for the branch, one by its number, and the end of a failed check's log, redacted. This
  computer's host does them (`answerServerStep`), in the step's repository alone.
- No redirect is followed. For a repository with another name now, the first question says so and names the
  command that helps.
- The stream closes when the page goes, when the person takes the access back, and after 10 minutes at the
  latest, or 60 for a repository on its way.

What stays possible in a step that runs: to read that repository, to put other content on the branch than the
page showed, to write the pull request's text, and to name another computer's task with a branch in the same
repository. `docs/INSTALL.md` tells the person.

If the line breaks in a push, main's request to GitHub ends without its end, so nothing moves there. The host
records that the push is not clear. The next press reads the branch first
(`docs/workflows/PR_STATUS_CARD_FLOW.md`). A host that starts has no page, so it leaves interrupted deliveries to
that press.

Nobody pulls on a server. So a step fetches GitHub's branches into `refs/remotes`, and a new task starts from the
newer commit there where the folder's own branch is behind it. The folder's branches do not move.

A repository comes into a hidden folder beside its goal and gets its name at the end. So it is there whole or not
at all, also when the person cancels. Its Git LFS files stay pointers.

## Limits

- A program that runs as the same account can use the socket, as it can use the account's other
  files. Codex in its sandbox cannot open it. `door.real.test.ts` proves this with the real program,
  without an account. Run it by hand on Linux with each new Codex.
- The preview runtime needs `lsof` on Linux.
