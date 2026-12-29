# Application previews

Task Monki embeds the Previewhost Node.js library in its host process. One
Previewhost runtime owns application processes, jobs, databases, ports, routing,
logs, retained configuration, secrets, replacement, and recovery for one profile.
Task Monki owns tasks, agents, worktrees, user authorization, and Design publication.

## Control and storage boundaries

`ApplicationPreviewService` selects a worktree and gives it the stable runtime
name `tm-<worktree-id>`. `TaskManagerService` checks task ownership and serializes
mutations against task deletion and Design operations. The renderer receives
Previewhost's structured status through the application-preview IPC contract.
It does not maintain another persisted runtime state machine.

The Previews page joins the runtime inventory with Task Monki's tasks,
repositories, and worktrees. It keeps only navigation state in the renderer.
Opening an application rechecks task/worktree ownership and the serving attempt;
Design openings also preserve the selected Design route.
Source-folder actions resolve the task, attempt, and source index through Previewhost
before using the existing desktop opener. They accept no renderer-supplied path
and grant no runtime source access. Removed captures remain unavailable.

Previewhost stores its runtime records, data records, and encrypted keystore
under the profile's `preview-runtime` directory. Normal previews use live source
folders, including uncommitted files and locally installed dependencies. Different
worktrees receive different names and managed data. An additional source can be
shared; before removing any worktree, Task Monki asks the runtime to release that
source. Release fails while any preview uses the folder or an overlapping path.

The renderer polls status while visible. Logs use bounded cursor reads from the
runtime and a bounded renderer buffer. Hidden log panels stop reading. Refresh
reconnects after a read error. Attempt selection and source selection remain
explicit; failure logs never silently become the serving attempt's logs.

## Configuration and authorization

The portable `preview.yaml` or `preview.yml` is the source for every ordinary start.
Task Monki parses edits with Previewhost's schema and saves them atomically.
The retained original filename and text must still match before replacement.
A conflict between both default files requires an explicit choice. The other file becomes `.unused`.
Runtime names remain internal; generated YAML uses a readable project name.

Task Monki keeps bounded, in-memory records of submitted file text and execution specifications.
These support changed-since-run notices and restoration during the session.
After restart, runtime descriptions support only the fields they actually retain.
Reconciliation produces a reviewable draft; it cannot reconstruct concealed environment literals.
If the file is absent, starting retained runtime configuration is an explicit fallback action.

External relative sources resolve against the registered repository checkout.
Explicit grants and selected locations last for the runtime session. Grants are shared across tasks.
A changed canonical source requires connection again. Choosing a folder never grants access.

Every ordinary start or replacement requires approval for its exact candidate.
Requirements and approval use the captured specification, even if the file changes during review.
Approval warns when setup jobs overlap sources used by any serving preview.
If this preview is already running, Task Monki reviews a restart before stopping it.
Approval captures the complete specification and is consumed once.
The runtime authorization must match that specification exactly; a mismatch requires ordinary approval.
Cancel changes nothing. Folder overlap is a warning about writes, not a sandbox guarantee.
On This computer, the project's record keeps the ids of the newest 20 configurations that the person
approved (`Repository.approvedPreviews`). An id (`previewKey`) covers everything that a configuration runs,
with the files of Compose that it names, and leaves out where the worktree lies. It approves nothing for the
person: each start of theirs asks as before. Only a look of a bot reads it.

Settings → Secrets is trusted desktop input. It lists names and usage, accepts
new values, and exposes no value-read operation. Values do not enter task events,
agent prompts, ordinary status, or ordinary logs. Previewhost owns encryption,
redaction, reference grants, lock/unlock, and optional macOS Keychain remembrance.
Binding removal does not delete a shared secret. Secret updates affect later
starts; a live process keeps its existing environment.

## Replacement, stop, and recovery

A replacement uses the existing stable application URL. Previewhost switches
routing after candidate readiness. A failed or canceled candidate normally leaves
the serving attempt available. Source edits and database writes are not rolled
back. Exclusive workers and Compose have stricter replacement boundaries; their
actual attempt state determines availability.

Stop joins application cleanup and retains managed database data. Data deletion
is a separate explicit operation against the displayed retained resources.
Rerunning a job requires a stopped preview. Jobs can change retained data, so
neither cancellation nor failed startup promises transaction rollback.

Closing a renderer or navigating away does not stop the main-process runtime.
Application shutdown closes Previewhost and joins cleanup. After a process crash,
Previewhost reconciles recorded owned resources without automatically rerunning
application commands. Native process identity must match before signaling a
process group. Cleanup debt remains visible and prevents unsafe reuse. Task Monki
retains worktrees and Design captures until the runtime releases them.

Logs are bounded and are not durable across runtime restarts. Configuration and
managed data remain available for an explicit restart. After a failed replacement and Stop, the next ordinary start reads the current file.
The runtime retains historical execution configuration independently.

## Design

Design still exports the inspected Git commit through `PreviewSourcePreparer`.
It retains captures at `<previewRoot>/<taskId>/<generationId>`, with the existing
store-owned markers. Previewhost uses the separate `<previewRoot>/previewhost`
directory; capture cleanup ignores directories without a matching marker.
Design owns browser access restrictions, revision history, and atomic publication
in SQLite. `DesignPreviewService` starts that source as a held
Previewhost candidate. The agent and canvas use a proxy limited to the candidate's
declared HTTP origins; external Open uses the selected runtime URL directly.

Previewhost's promotion callback runs the existing Design settlement transaction.
If settlement fails, the old route remains. A Design's canvas route serves the
revision its canvas shows: nothing while a cutover records itself, then
the new revision, after which the host emits `design.updated`. Each canvas lease
is bound to the revision it was made for. After durable publication succeeds,
old-source cleanup failures are reported without undoing the revision.
Cleaned captures release their source approval, so repeated updates do not consume
an ever-growing source grant list.

Saved Design captures are read-only in ordinary configuration controls. Stop the
Design preview before editing workspace configuration. Restarting a Design
revision exports its exact commit again; starting ordinary setup reads the live
workspace configuration. Neither operation edits a historical capture.

## Looks of a bot

A bot looks at the pages of a task that it leads, or at those of a project as its default branch is now
(`src/core/bot/BotLooks.ts`). A preview that serves the files as
they are now needs no right. `ApplicationPreviewService` reads the files as one tree right before an attempt
runs (`filesOf`), and compares it at the look, so an old build is started anew.

`startKnown` starts a preview without a press. It needs the bot's right to run previews and a configuration whose id
the project's record holds. A missing secret, a folder that is not connected, or a job in a folder that another running
preview uses needs the person. Previewhost asks once more before it runs anything, and
an answer without a press is given only for exactly that configuration, once. One look goes on at a time. What a
look started stops two minutes after the last look, or as the next look opens another project or task. Data
that it made goes with it. A preview that the person opened or started is theirs and stays.

A bot reads why a preview does not work with `report`: the snapshot of the Preview page, the configuration as it stands,
and the end of the log of the last run, of the service that failed where one did. This needs no right, and it starts,
stops and approves nothing. Previewhost masks the secrets that it lends. `report` masks every other text that looks like
a secret, also in the configuration and in errors, before it leaves the service. The bot gets it all as quoted data.

**Try it** on the card of a finished task (`tryTask`) opens the page in the person's own browser by the same way, and
takes its place among the looks. Where only their yes to the preview is missing, the card for its start comes in the chat of
the bot, before all others, and the page opens after it. Where something else is missing, the task's Preview says what.

The browser is the one of Designs, with an owner. For a task its policy has no action that presses, writes or runs a
script. Its proxy lets it reach the declared origins of the attempt and nothing else, and sees how each document,
script and style was answered. A page counts as seen only with all four pictures (wide and phone, light and dark),
a status under 400, the address that was asked for, all of its own scripts and styles, something on
the screen, and files that are the same before and after. `BotLead.looks` names the change that the pictures show.

`look_at_page` answers with the pictures and the words of the page. A call waits 40 seconds for its look. A longer one goes
on, and the next call with the same input gets it, if the task still has the files that it shows. The time of a look does not
count for the turn of the bot.

The picture from before comes from the bots' own checkout of the project: a task with `Task.botCheckout`, which no list
shows. The app moves its worktree to the newest commit of the default branch, and prepares it
as the person saved it for new worktrees. The same checkout serves to look at a project without a task, which counts for no
change, and to measure how fast a page opens. For these two the app asks the Git host for that commit and fetches it. No
branch here moves with that. Where the host does not answer, the commit that this computer knows counts.

What a look needs from the person the app asks with a card in the bot's chat (`LookCards`), one thing at a time. Pages that
wait for the same thing share a card. A yes stays on its card as an answer until its end (`isAsked`). Then a message names
the pages to the bot, and it looks. After **Not now** only a message of the person brings the card again, for a preview in
the whole project. **Stop all**, or turning the bot off, ends what a yes began: the start of a preview, the draft of the
Preview agent, and the call after them (`BotLooks.endAll`).

- **Set up a preview** (no `preview.yaml`): the press asks the Preview agent for a draft, in the task whose page is wanted or
  in a new task of the project. The person saves, starts and approves it there as always. The wait ends when that preview
  serves, or when the configuration is on the default branch. The app looks there once a minute as long as such a wait is
  open, asks the Git host as often as about a pull request (`askHostEvery`), and gives it up after a week.
- The bot leads the new task of the project, although its agent has no turn. Once that preview serves, the app hands in the
  change by itself (`LookCards.handIn`), and says in one sentence that the look comes after the file is on the default
  branch. The person read the file and approved all that it runs, which counts as the review of exactly this change
  (`deliver.read`). If the start changed other files too, nobody read those: the bot is called to settle them first.
- **Start the preview** (no right to start it, or a configuration that nobody approved): the card shows all that would run
  (`previewRunCard`), and keeps the id of the configuration. The press is the person's approval of exactly that id and is
  kept with the others. **Always start it** also gives the right that Settings shows as **Run previews**, for every
  configuration that the person approved once. If the file changed meanwhile, nothing starts, and the card shows the new one. A run that does not
  fit on a card whole is approved on the page of the preview alone.
- **Download the browser**: asked only once the preview runs. The card starts the download of Designs. Where no browser
  exists for the system, the task's card says so and leads with **Try it**.

A step of a preview can write files as it starts. In the bots' own checkout only previews write, so there its commit names
the files. In a task the same yes starts the preview once more with them.

## Source roots and files

A start, a step rerun and a retained start allow the worktree as a
Previewhost source root; an approval does not. A read leaves the roots as
they were, on any host. Previewhost checks prerequisites only for a root, so
before a first start a read allows the worktree for its inspection alone and
releases it; a run configuration read does the same, and without room still
reads, with the check's refusal. Starts, retained starts, step reruns, a
restart's approval and that passing grant take turns per worktree
(`withRoot`). A read uses a root without waiting whenever Previewhost holds
it and no read's grant is in flight (`granting`), so a start or a restart's
stop does not hold reads back; work in a turn reads with that very turn. When
Previewhost has no room for another root (32) or cannot release it, that
read describes nothing. Near the cap, a reader's passing grant can make
another worktree's start fail `BUSY`. A release refused because a live run
uses the folder leaves the grant in place. A restart's approval checks that
its review is still current right before approving it, so a cancel answered
meanwhile stands.

Files Task Monki reads from a worktree to describe or propose a preview
(`preview.yaml`, manifests, lockfiles) go through `readContainedFile`. Their
folder must resolve inside the worktree. The file is opened without
following a link or waiting on a writer, must be a regular file, and is read
up to a cap.

## Packaging

Previewhost is installed from npm through the application dependency and lockfile.
The desktop package unpacks it from ASAR so its supervisor and native Keychain
helper can execute. Previewhost runs in a preview host process
(`src/core/preview/PreviewHost.ts`): the service calls it over a JSON IPC
channel and answers its authorization requests. The host's configuration
(`createHost`'s `executables.previewHost`) names the executable, the host's
entry point and Previewhost's `supervisor.js`: Electron's executable in Node
mode and the unpacked supervisor on the desktop, the system Node in
development. No global CLI or MCP daemon is required.

## Verification

Owner-boundary tests live beside `ApplicationPreviewService`,
`DesignPreviewService`, and the Design coordinator.
Previewhost tests cover its lifecycle, secret, database, and process boundaries.
`npm run verify:packaged-preview` exercises the packaged library and supervisor
with temporary sources and synthetic secrets. Renderer DOM tests cover controls
and authorization interactions; the actual Electron workflow remains necessary
for visual, focus, layout, and packaged verification.
