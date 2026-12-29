# What each page shows

This file says which facts a page shows, in which order, and who holds the next step. `DESIGN.md` says how
everything looks, and the parts draw it (`docs/design/PARTS.md`). `docs/PRODUCT_WORKFLOW.md` says what each
step does.

## A task in a list

**The card of a task** has one order: the project, only when the list has more than one; the state, only
when the lane does not say it; the title; one quiet line for a copy of another task or for the findings of a
review; then the pull request with its number. The progress of its checks shows only when the state does not
say it. The whole card opens the task. While its name is changed, a field with the same words
stands exactly on it, there and in the title of the page, and nothing around it moves.

**The Inbox** has one row for each task that waits for the person: the kind of the decision, the title, why
it waits, one recorded fact, and its age. A plain question about a command can be answered in the row.
With nothing in it, one sentence says so. What a bot asks has a row of its own with the bot's character, and its
answers stand in the row. A led task has no second row while its bot looks after it or asks for it.

A review that ended waits in one of four words, the same on the card and in the Inbox: Agent asked a
question, Review failed, Fixes ready for review, Needs changes. It also says so in a toast, except on a page
that shows the result.

## The page of a task

The left column tells the story, in the order of the work: the next step, the request, the result, the
review. The right column holds the record: the pull request, the details, the preview, the history. A
section without content is not drawn, because the next step already offers what did not happen yet.

**The next step** (the Now panel) is the one raised thing on the page. One owner holds it, by the order in
`docs/PRODUCT_WORKFLOW.md`, "UI priority": a question of the agent, the checkout, recovery, work that runs, an
open pull request, finishing, setup, or how the task ended.

- Its title is the word of the card, except where that only repeats the stage. An owner that knows more says
  its own words, such as which command the agent wants to run.
- It has at most one fact, and at most three steps. The others stand under More.
- A review that asks for something holds the panel even while a pull request is open. After the person
  dismissed the last finding, the pull request holds it again.
- **Mark done anyway**, against open evidence, is always under More.
- While another step holds the panel, the steps of a pull request stand in a quiet section under it.

**An open pull request** names one blocker and the way through it, in this order:

1. evidence that was read for older code, or a push that was refused;
2. a checkout that is not in step with it, and fixes of the agent that nobody pushed;
3. a base that moved;
4. failed checks;
5. comments and answers;
6. ready for review, then merge.

The title, the fact and the first step name the same blocker, and so do the board and the Inbox. Failed
checks are listed, three at most, and each opens the end of its log. After the person's latest answer the
pull request waits for its reviewers, and nothing asks the person until one of them answers. While an agent
works, nothing about delivery asks either. Mark as ready is one press. Merge and Reply first show what goes
out.

**The record of a pull request** has one line for each gate: checks, reviews, threads, merge. Merge is left
out while another gate says what holds it. It has no steps. A list of checks opens under its line.

**The history** has the date once for each day, then what happened, when and who recorded it. Debug holds the
whole record.

**A task that a bot leads** says so in its details, **Handled by**, with **Take over**. Another task offers
**Hand to** there. The brief of a bot tells which notes went to the agent, and opens them.

## Review

The change is read in two ways. **The Guide** walks through it, one intent after the other. **The Diff**
shows all of it, in the order that matters. Both draw the code with the same files, rows and threads.
`docs/workflows/AGENT_REVIEW_WORKFLOW_LIFECYCLE.md` says when a review is current and what a request sends.

- **The bar** has the choice of Guide and Diff, then the state of the review and its time, or the agent's
  question with a step to it. In the Diff the menu **Compare** follows, and a menu for the order of the files.
  The step of the review stands at the end. **Run review again** is the main one while the review is out of
  date, until a request is written.
- **Compare** offers all changes, the changes since the review or since the last one, each commit, and what is
  not committed. It never offers an empty choice, or one that shows the same as another. While a commit is
  read, the steps to the one before and after it stand beside the menu.
- **The list beside the Diff** has the files, with how many were viewed, or the feedback. A filter keeps the
  files whose path has every word. The files stand by importance: open blockers and majors, code with its
  tests, styles, configuration, documents, then generated files, folded. The feedback stands by what happens
  to it: to send, suggestions, on the Git host, and settled ones folded at the end.
- **The brief** stands over the files: the request, what the agent reported, and the summary of the review.
  After the agent answered a request, its answer to each item stands there too. It is open at the first visit
  and when an answer is new.
- **A file** shows its path, what is unusual about it (renamed, invisible characters), its open findings, its
  counts and whether it was viewed. A viewed or a generated file folds, but its open findings stay in view.
  The file can take the whole page.
- **A press on a line number** opens a comment, and a drag takes several lines. One comment is written at a
  time. Escape never loses words: it leaves a written comment open, and **C** returns to it.
- **Revert** puts a file, or one change of it, back to what the shown comparison starts from. The step for the file
  stands last in its menu. The one for a change stands at the end of the row over it and shows with the pointer or the
  focus, and a right click on its lines offers it too. The notice of it has **Undo**. While an agent works the menu says
  so. A commit, an earlier version, a checkout of somebody else and a reader's page have no such step.
- **Hidden lines** open where they are, 20 at a time or all. They can open only while the checkout has the
  file that the review read. If it does not, the menu says so.
- **A finding** shows its severity in words, its lines where its place does not say them, and its steps: Add to
  request, Ask, Dismiss with a reason. Blockers and majors are in the request from the start. A dismissed one
  folds to one line with its reason and Restore.
- **A thread of the Git host** has the same place and the same form: its state, Add to request, Ask, Resolve,
  Open. The last row is the field for a reply. Nothing is posted until the person posts it, and nothing is
  resolved unless they choose it. After the pull request ended, nothing can be answered here.
- **The person's comments** are kept with the task as they are written. A comment that was deleted can be
  restored until the request goes out.
- **An answer of the agent** never settles an item. The person accepts it, or adds the item again with a
  comment that quotes it.
- **The foot** has the field to the agent, what the request holds, and one main step: **Request changes**
  while something is in it, or the step that finishes the task. The list of the request shows what goes out
  in the order in which it is sent, and what is left out.
- **An out-of-date review** keeps its threads as context, without Ask and Dismiss. The bar says it, so no
  thread says it again.
- **A commit** is read as history: its own brief, then its files. Nothing is written, asked or marked as
  viewed on it.

**The Guide** begins with an overview: who wrote it, the summary, at most three points to look at, and one
line for each intent with its files. Then each intent has a column beside its code: its title, the
explanation, at most two points, and its files. Its code begins with the change that matters most. The rest
opens in place, and nothing over it moves. A phrase of the explanation can point at lines: it marks them,
and a press goes there. A change with one intent has no overview.

Without a walkthrough the files stand by folder, and the column says why there is none, with the step that
makes one. While it is written, the latest step of the review stands there. A walkthrough of older code stays
as context.

**Keys.** G changes between Guide and Diff at the same line. J and K go through the files, [ and ] through the
intents or the commits, N and P through the open findings. V marks a file as viewed, D dismisses, A asks, F
adds to the request, R replies, C returns to the comment, / goes to the filter. Cmd+Enter opens the request,
then sends it. Shift+Cmd+F gives a file the whole page.

## Chats

`docs/workflows/CHAT.md` says how a chat works.

- **The Agent tab is the chat of the task.** Before its first message it shows what the task asks for, as the
  message that it will be, and the step that sends it.
- **The Chats page** has the list and the open chat. The step at the end of its bar is **Make it a task** or
  **Open task**.
- **A side chat** stands beside the page of a task or beside a chat. An answer that the page can use carries
  that step at the end of its row. A question about a finding or about lines of code shows them in the field.
- **A quote** in a person's message, such as an answer of a side chat, stands as a quote. The agent gets the words
  as they were written.
- **A new chat** is one field in the middle of the sheet, with the project and the model in its row. The menu has
  the projects, then **No project**, then **New project…**. The project used last stays the choice. A chat begins
  with No project only where the person has none, or says so.
- **New project** is a dialog with a name and a folder. Either changes both, and the folder's line is all that is
  made. It opens from that menu, from New task, which it stands in for, and from **Make it a task** in a chat
  without a project, with the chat's name in it.
- **A folder without a commit** opens one dialog, wherever it is chosen: the files of the first commit, what stays
  out and why, and **Set up Git**. Nothing is made before that step. What holds a secret is told, and no choice
  puts it in. What only looks like one stays out until the person checks it.
- **Find** (Cmd+K) is one field over the page. Under it stand tasks, chats and Designs, each under its own name,
  then the steps of the app: what can be begun, the pages, the parts of Settings and the other themes, each with
  its keys. Without words the things that changed last lead. With words, what was found stands before the steps
  that fit, also archived things, and a row shows the words around the place that was found. More than a few of
  one kind fold behind one row. What a bot and the person said, the notes, and the files of the projects by their
  names stand after them. A task opens on its page, or on the page of the chats in its chat. **Find in a chat** (Cmd+F) stands at the top right of the
  chat and says which place of how many it shows.
- **Bots stand over the groups**, each with its character and one line for how it is. Under it stands its work:
  what needs the person, what works, one line for what waits for a task, and one for what is done today. A led task
  stands there alone. Of a bot that is not open the list shows what needs the person and up to four more. While
  the pointer is on the list, a row that changes says so in its place. The app opens where the person left it, on
  Chats or on the tasks. Cmd+J leads to the main bot from every page.
- **The chat of a bot** has the bot at the field, on whose edge it sits. What only the person can settle is one card
  between the two, one at a time. A short talk stands at the field, and an empty one is the bot alone with its field
  in the middle. Its first page is one card with its projects, agents and notes, and **Get started**.
- **The chat of a task that a bot leads** begins with the life of the task in one line. At its field stands that
  the bot waits while the person writes, with **Take over**. A red check says its cause in a card.
- **A bot's other pages** stand in its title bar beside Chat: **Goals**, **Memory** and **Agents**. They are read, so
  what can be changed is a word in a sentence that opens its choices. An empty page says in one sentence what comes
  there.
  - Goals has one goal large, with the values that the app measured as a line and what the bot would do next. The
    others have a row each. What comes up is one sentence, and opens as a list by its days.
  - Memory has the notes about the person, then those of each project. A note opens in its place, where its words and
    where it counts can change. A forgotten one can be restored.
  - Agents has the rules of who does what as sentences, then one row for each agent with what is left of its limit.
- **What a bot is allowed until a time** is one line in its title bar, which opens the list and **End now**.
- **New bot** is in the menu of the list, in the bot's own menu and in Find. It asks what the bot does, and offers
  four that are ready. Then one page has the purpose in the field that the character sits on, and all else as
  one sentence whose words can be changed. The bot opens on its own first page.
- **The groups of a list** are Needs you, Pinned in the person's own order, then the rest by time or by
  project. Archived is one row at the foot. Archive takes the row away at once and offers Undo. Delete
  asks first and says what goes and what stays.

## Designs

Where the platform has no canvas there are no Designs, and nothing in the app names them.

The chat of a Design is the same chat, with the canvas beside it. A turn that made a version ends with that
version and its menu. One that made none says why. The versions stand over the canvas as one choice. While an
earlier one is chosen, **Restore as new** stands beside them. A canvas without a page says why. While a menu
or a dialog lies over the canvas, its last picture stands in its place.

A new Design is one field, as a new chat is. What it starts from is a choice in its tools.

## New task

The source is chosen in the place of the title: new work, an issue, a pull request or a checkout. Then come the
project, the title, which comes by itself when it stays empty, and the description with the
agent's settings. The foot has Cancel, **Create task** and **Start work**, which also sends the first message.

- What the work starts from stands at the end of the project's name: the branch that is checked out, or another
  one that the person chooses. A project with one branch shows none.
  Its list has what is checked out first, then the default branch, then the newest work. The branches of tasks
  stand last, under **Tasks**, with the task's words and its short id. Every list of bases has this order.
- Work that already has a task stays in its list with "Has task". Chosen, it asks for nothing more, and the
  main step is **Open task**.
- A checkout that Git has locked, whose folder is gone or that is on no branch stands last in the list, with what is
  wrong and what the person can do. Task Monki changes nothing about it.
- A refined description is an object under the field, with Revert and Accept.
- Why the two steps wait stands at the start of the foot, unless a notice says it: what the text needs, the
  place, what is still read, or files that failed.
- If nobody knows whether a task was made, the dialog says "The task may have been created." and what follows
  from it.
- If there is nothing to fill in, one fact stands in place of the fields, and the main step resolves it.

## Settings

- **Agents** has one row for each agent: its mark, its name and its state. One row is open at a time. It holds the
  ways to connect, the step of the chosen way, the switch and the options. A computer without a keychain keeps no
  key, and says so in place of the key's field.
- **Bots** has the main bot with its four settings under its character, then a row for each other bot, which opens to
  its purpose, its projects and the same settings. What a person can say in the chat is no setting. Deleting one
  says that its notes and tasks stay.
- **Models** has the default model of each role. A role whose agent is off keeps its model and says so.
  Nothing else takes its place, and its work waits with that reason.
- **The menu of models** has one group for each agent. Agents that are not connected share the last row, which
  opens them in a dialog over the page. It never says who pays. That is said where the account is chosen.
- A task whose agent is signed out offers to connect it in place of Retry and Continue.

**The first setup** is one column of the same rows: the project, the agent and Git, then **Finish setup**,
which only Git can hold. That step opens Chats on the main bot, which is there from then on, also where Git came
only during the setup.

## This computer while its host is not ready

Only the parts of this computer say so, in their own place. The window, the rail and the other hosts stay
usable. The words name this computer, never its host process.

- **It starts:** each page stands in its own layout, and its readings wait.
- **It starts again:** one quiet line stands where the content goes, after the pending delay.
- **It stopped:** a title in the words of the state, at most one fact, the one step that helps, and the
  output under Details.
- **New task** keeps its place and says in its tooltip why it waits.
