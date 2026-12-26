# Task Monki: interface guide

The contract for anyone building UI here, human or agent. Follow §1 for every
change, check the result against §14 and §15, and look values up in the quick
reference, §7 to §12 and Appendix A. Appendix B records what was decided for
specific screens; the rules above it still apply there. Theme authoring lives in
`docs/design/THEMES.md`.

**The test of this document:** a control added by someone who has never seen the
app is indistinguishable from one that shipped a year ago, in size, words and
place.

## Quick reference

Every value here is a token; the cited section owns the details.

| Need | Value |
|---|---|
| Faces | Instrument Sans (`--font-ui`) for the interface; Geist Mono (`--font-mono`) only for strings the user copies: paths, hashes, branches, commands, payloads (§8) |
| Type | 22 page title, 17 a walkthrough's chapter, 15 heading, 13 body and labels, 12 help and group labels, 11.5 metadata (`--t-*`); weights 400 and 500 only (`--w-*`) |
| Line boxes | 16, 18, 20, 24 and 28 (`--lh-*`); the 1.55 factor only for multi-line prose |
| Heights | 32 decision controls, 28 toolbar controls and icon buttons, 24 controls inside a row, 20 badges and avatars, 28 dense rows, 36 rows and file heads, 40 a toolbar under a head, 48 heads and two-line rows (`--h-*`, §3) |
| Radii | 4 marks and keys, 6 rows and badges, 8 controls and anything shorter than 40px, 10 menus, 12 cards, sheets and tables, 14 modals (`--r-*`, §9) |
| Spacing | 2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48 (§9) |
| Colour | roles, never values (§7): planes `--ground`, `--panel`, `--surface`, `--reference`, `--well`, `--card`, `--control`, `--overlay`; over any plane `--field`, `--hover`, `--sel`; heights `--shadow-card`, `--shadow-control`, `--shadow-pop`, `--shadow-modal`; ink `--text`, `--text-soft`, `--muted`, `--faint`; lines `--hair`, `--field-edge`, `--edge-raised`, `--edge`; `--accent` for action, focus and running work; `--waiting`, `--blocked`, `--verified`, `--idle`, each with `-ink` and `-bg` |
| Buttons | `Button`: main (one per surface), plain, danger. The place says 32, 28 or 24 tall, and whether a plain one has a ground (§10) |
| Icons | `Icon` by name at 13, 16 or 18, 12 only inside a 16px mark; an agent has its name and no icon (§8) |
| Motion | 120ms feedback, 180ms menus, 220ms modals, 280ms drawers, 200ms something moving; ease out; nothing animates when a tab opens; keyboard actions are instant (§12) |
| Cursor | the arrow, everywhere |

---

## 0. Source precedence

When two sources disagree, the higher one wins. Never average them.

1. **This document and the token layer** decide *how*: size, type, weight,
   colour, radius, spacing, motion, and which shared component.
2. **The shipped app** decides anything the document leaves open: match the
   closest shipped surface of the same archetype (§11.1), at its measurements.
3. **A mock, a spec or a reference app** decides *what* is shown and *where*. It
   never decides size, weight, colour or spacing. A header drawn at 40px is built
   at the system's 36px; a reference's purple is this theme's accent.
4. **Your judgement**, last, inside the gate in §16.

If the shipped app contradicts this document, follow the document and flag the
divergence. Never add a pattern whose only justification is that it looked good
in isolation.

---

## 1. How to design a change

Run these steps in order for every UI change, from a new screen to a moved
button. Write the answers to steps 1, 3 and 4 in the plan or the PR. A change
that cannot answer them is not ready to build.

1. **Name the moment.** Which lifecycle stage is the user in
   (`docs/PRODUCT_WORKFLOW.md`, "UI priority"), what must they know, and what is
   their next step? One sentence each.
2. **Find the shipped pattern.** Open the running app and find the closest
   surface of the same archetype (§11.1) and its entry in Appendix B. Reuse its
   component and its measurements (§10 lists the shared components).
3. **List every element and its job.** For each one: what the user learns or does
   with it, and why it sits where it does. Delete any element whose job another
   element already does: a label beside an icon that says the same thing, a
   status the badge already states, a sentence that restates the buttons.
4. **Place it** by §4: on the thing it changes, in space that thing already has.
5. **Size it** by §3: the container decides the control, the icon and the type.
   Nothing is larger than its neighbours.
6. **Write the fewest words** by §5. Then remove one more.
7. **Define every state** by §6: rest, hover, press, keyboard focus, disabled and
   why, pending, empty, error, stale, and the longest real content. Decide what is
   hidden and what is disabled.
8. **Define motion** by §12. The default is none.
9. **Pass the quality gate** (§15) in the running app, on real data, in both
   modes, at the minimum window. Then hand it to an independent reviewer.

**Study references first.** Before designing a surface, look at how Linear,
Claude, Codex and Cursor handle the same moment: a diff, a composer, a list, a
settings row. Take the idea: what is shown, what is left out, where the action
lives. Never take the measurements, colours or type; build the idea from this
system's tokens and components. Say in the PR which reference you used and what
you took.

---

## 2. Principles

1. **Meaning over decoration.** Every element carries information. A card, a
   divider, a shadow, a hue — each must answer *what does the user learn from
   this?* If the answer is nothing, delete it.
2. **One fact, one owner.** A value appears once per surface, in the place with
   the authority to state it. Repetition reads as two different facts.
3. **Structure is an object on a ground, not an outline.** A thing has a plane of
   its own, and light and shadow show that it lies above the plane below. A box that
   is only a border, and paint without depth, both look poor.
4. **Quiet by default, loud on purpose.** Colour, weight and motion are a budget.
   Spend them where the user must act, and nowhere else.
5. **Dark is not inverted light.** Both are first-class. In dark mode a higher thing
   is lighter, and its top edge catches light. In light mode an object is white on a
   quiet ground, and a soft shadow lifts it.
6. **Tell the truth about state.** Never show a spinner for something that isn't
   running, a stale value as if it were fresh, or a disabled control with no
   reason attached.
7. **Density with air.** Operators scan long lists. Whitespace organises; it does
   not pad. An empty-feeling panel is a layout problem, not a content gap.
8. **Native desktop, not web page.** No hero sections, no marketing gradients, no
   full-width centred columns, no bouncy easing. The reference points are Linear,
   Claude, Codex and Cursor, and macOS system apps.
9. **Facts, not instructions.** A title states what is true; a button says what
   it does. A sentence earns its place only when it changes the decision in front
   of the user (§5).
10. **App scale.** The app is dense and slim: 28px controls, 36px rows, 12 and
    13px type at two light weights. Nothing is larger, heavier or louder than its
    neighbours (§3).
11. **Coherence over local polish.** A change looks like it shipped with the app.
    A variant that looks better on its own and different from its neighbours is a
    defect (§0).

---

## 3. Scale

Task Monki is a dense desktop app: 28px controls, 24px inside rows, 36px rows,
12 and 13px type at two light weights. A component is sized by the container it
sits in, never by how it looks alone. A mock that is larger than the shipped
surface beside it is built at this table, not at the mock.

| Container | Height | Controls inside | Icon | Text |
|---|---|---|---|---|
| Page head | title line `--lh-title` | `--h-control` buttons, `--h-icon` icon buttons | 16 | 22/500 title |
| Tabs, and the head of a panel beside them or over the page | `--h-bar` 40 | `--h-toolbar` 28 | 16 | 13; a panel's name 13/500 |
| Name of a group | `--h-toolbar` 28, with a step or without | a 28px step | 13 | 12/500 `--muted` |
| Toolbar under a head (the Review bar) | `--h-bar` 40 | 28; a segmented track holds 24px segments | 16 | 13; meta 12 |
| Content row, table head, file head | `--h-row` 36 | `--h-compact` 24 | 13 | 12 to 13 |
| Dense row: rail, index, menu, diff gap | `--h-row-dense` 28 | 24 at most, usually none | 13 | 12 to 13 |
| Row of a list or a table on a card | `--h-row-tall` 48; with a second line 8 above and under its words | 32 | 16 | 13 with 11.5 meta |
| Code line | `--lh-body` 20 | the 16px comment "+" in the gutter | 12 in the 16px mark | mono 12 |
| Decision surface: form, modal, Now panel, Review foot | | `--h-control` 32 | 16 | 13/500 labels |

- **Under 40px, controls are compact.** Anything inside a row shorter than 40px
  is `--h-compact` with a 13px icon. A 28px icon button inside a 36px row is the
  most common scale defect.
- **One height per row.** Never mix two control heights on one line.
- **A disclosure is its row.** A file or section toggle is the 13px chevron and
  its label at the row's own height, never a separate large button.
- **Type is 13 for what is read, 12 for what is scanned, 11.5 for metadata.**
  Nothing in a dense surface is larger than 13 except a page title, a section
  heading or a walkthrough's chapter. A chat is no dense surface: its words are
  14px (§8.2). Weight is 400; 500 marks titles, labels and
  the one emphasised word in a row.
- **Heights are tokens.** `height: 36px` is the same error as a hex colour; use
  `--h-row`.
- **Reading text has one column**, at most `--w-read` (640px) wide. Lists and side
  panels use the rest of the window. Opening a panel does not change the column
  while there is room. When there is not, the list closes first, and the column
  gets narrower last. The list of chats is 248px wide until the person drags it,
  between 200px and 420px.
- **Check against the neighbour.** At the smallest default zoom (125%), beside
  the closest shipped element, a new one must not read bigger, heavier or
  louder.

| Don't | Do |
|---|---|
| A 40px Review file head with a 28px chevron button and a 28px ⋯ | A 36px head, a 24px toggle and ⋯, a 13px chevron, a 12px path |
| A 22px comment column between the line number and the code | The 16px "+" inside the line-number cell, shown on the hovered row |
| A Review header in a 44px band below the window's top bar | The title in the top bar; the 40px Review bar directly under the tabs |
| A spec mock's 15px brief text and 32px buttons inside a dense tab | The tab's 13px text and 24px controls; the mock decides only what and where |

---

## 4. Placement

Where a thing goes follows from what it acts on and who owns the fact.

| Thing | Goes | Never |
|---|---|---|
| The page's title | the page head; on a task's working tabs (Agent, Review, Preview), and on a reading page scrolled past its head, the window's top bar | a second bar inside the page that repeats it |
| The surface's one primary action | where the eye ends: the right end of the Now panel, a modal, the Review foot. New task in the top bar is filled only on the Tasks page, which has no other | among secondary actions in a toolbar |
| An action on one item | on the item: its row's hover slot, its head, its ⋯ menu | in a page toolbar away from the item |
| An action on a line of code | in the line-number gutter | in a new column that pushes the code right |
| A link to another tab | the right end of its section's header | inside body text |
| A state | once, in its owner: the badge on a card, the reason line in the Inbox, the Now panel title on a task page, the state in the bar of the Review tab | as chip, headline and section label together |
| A count | beside what it counts: a segment, a heading, a summary button | on a page tab; as a number over a rail icon |
| A disabled action's reason | beside the actions, once, tied by `aria-describedby` | under every disabled button; in a tooltip alone |
| Overrides and rare actions | last, under More | before the primary |
| A destructive action | last in its menu after a `--hair`; in a confirm, Cancel comes first | a filled red block beside the primary |
| Scope and view controls | the toolbar: scope on the left, view on the right | inside the content |

- **Use the space the element already has** before adding any: a gutter, a
  head, a hover slot reserved at rest, a menu. A new bar, column or row is the
  last option. A bar that repeats the window's top bar is never an option.
- **Near what it changes.** An action whose effect is out of view is in the
  wrong place.
- **The title moves with its row, and nothing it carried is dropped.** Wherever
  a page's title sits in the window's top bar, its row comes with it: the task
  menu, the head's steps the tab does not offer itself (Run agent review on
  imported work, Move to review), and Go to request where the tab does not show
  the request. A fact the tab's own surface states stays there: the Review bar
  carries the agent's request, a stopped run and Run review, so the title row
  does not repeat them.
- **A list beside a page stands in the page's sheet**, on `--panel`, in Chats, Designs,
  Settings and Review alike. The rail stands alone on the ground. The row of the open object repeats no state that
  the object shows.
- **One button opens and closes a panel**, at one place. When a panel opens or
  closes, nothing in the bar above moves.
- **What waits for the person stands directly above the field that answers it.**
  Waiting messages share one ground with the field.
- **A reader at the end of a chat stays at the end**, however fast words come. Their first
  step up leaves it, and then nothing that comes moves what they read.
- **What closes at the end of a scrolled page leaves its space** until new content
  fills it.
- **The same thing sits in the same place on every surface.** Actions at the
  right, declining before accepting, the primary last, cancelling the whole
  request apart at the left.

---

## 5. Words

Copy is held to the same budget as colour. The best label is no label.

**Words or none.** Before writing any text, ask in order:

1. Does an icon, a state, a position or the control's own label already say it?
   Then write nothing. An icon-only control is named by its tooltip.
2. Does it change what the user does next, or prevent a likely mistake? If not,
   write nothing.
3. Is it a fact about this subject right now? Then write one short fact, never an
   instruction about how to use the interface.

**Rules**

- A title states what is true ("Ready for review", "Codex wants to run a
  command"); a button says what it does, as a verb and an object: "Request
  changes", "Delete branch", never "Submit" or a bare "OK". Sentence case, no
  closing period, no ellipsis on a resting label, and a gerund only as a state
  ("Saving…"). Labels don't change on hover.
- One fact per line. Never join two facts with a middle dot, a bullet or a dash;
  separate them with space, a column or ink.
- No em-dash in interface copy, and no "state, do this" or "do X, or Y"
  headlines.
- A state has one name, the one the status function returns, on every surface.
  It is said once per surface.
- A fact true of many rows is said once, where it can change, never copied onto
  every row, option or message. A reason is a few words, never a tail that
  repeats where the reader already is.
- An empty surface shows nothing, or one noun phrase stating the fact: "No file
  changes", "No findings". It never says what the surface is for or how to fill
  it. If one action resolves it, the action stands alone. No illustration, no
  second button.
- An empty side chat shows its field; the placeholder names what to ask.
- A disabled reason names the missing precondition in a few words: "1 of 2
  answered", "Write a message first". When the reason is that there is nothing to
  act on, hide or replace the action instead (§6).
- A composer shows at most the reason sending is blocked. No hints that explain
  a control ("Paste or drop files", "Read-only" and "Task prompt" are not hints).
  Placeholders end without an ellipsis.
- Name roles, not vendors, in copy Task Monki writes: "the agent", "the
  reviewer", or the runtime's name read from data. Never "Comment for Codex".
- Numbers are digits in tabular figures: "2/7", "1 fix, 2 comments".
- Never "Click", "Please", "successfully", "Note:", "Tip:", an exclamation
  mark, an emoji, or a marketing word.
- Provider text is quoted and attributed, never set as Task Monki's own.
- An error names its real cause, who can resolve it and the one step they
  take, with that step beside it when the person can take it here. Words that
  cover several causes ("could not answer", "did not answer") are for an
  unknown cause alone, and no internal word reaches an error. The error's type
  says who it was written for: a `UserFacingError` reads as written, and any
  other reads "That did not work.", or the step that failed, with its own words
  under Details (`src/shared/userFacingError.ts`).
- A person is named by their name. With none set, the part of their address
  before the @ stands in ("dana"), the whole address in its tooltip; the whole
  address shows only where it is the subject, as in an account's sign-in.

**Real cases**

| Don't | Do | Why |
|---|---|---|
| "Viewed" beside a file's checkbox | the checkbox alone; tooltip "Viewed (V)" | the checkbox's state is the fact |
| "In the request · blocks finishing" under a finding | nothing; the foot's summary counts what goes out | restates a known rule, with a middle dot |
| "Nothing to send" beside a disabled Request changes | the foot shows the finishing step instead | disables a button to explain an absence |
| "Starts a follow-up…" under Request changes | nothing | the verb already says it |
| Composer hint "Paste or drop files" | the plus with its tooltip | explains a control |
| A side panel's empty state "Answers read the task without interrupting it." | the field, placeholder "Ask about this chat" | an instruction where a placeholder works |
| "Ready for review" headline, a "Review" chip, a "Review" section label | the Now panel title alone; the track names the stage | one state, three carriers |
| "Review ready, request changes or finish" | "Ready for review" and the two buttons | a state-plus-instruction headline |
| `main · a1b2c3d4` | `main` then `a1b2c3d4` in mono `--muted`, 8px apart | one fact per span; no separator glyph |
| Tooltip "Inbox · 20 waiting" | "Inbox, 20 waiting" | no middle dots, anywhere |
| A finished answer's footer "Completed" | its time, and a duration when the work took one | the absence of an error already says it |
| "Checks failed" badge beside "checks failing" | the badge alone | the same fact twice |

---

## 6. States and behaviour

### 6.1 Show, disable or hide

- **Hide** an action the user cannot take in this state and would not look for:
  Request changes when nothing is queued. Show what the moment needs instead,
  such as the finishing step.
- **Hold** an action the user expects here but cannot take yet, and state the
  precondition once beside the actions: Submit on a two-question request with
  one answer reads "1 of 2 answered". A held step keeps the focus and says why to a
  screen reader too (`held`). `disabled` is only for the moment in which another step runs.
- **A control that looks enabled succeeds.** Check preconditions before the
  click, not after. If a run cannot start, Start is held with its reason; it
  never fails into a toast.
- A pending control shows pending on itself, marked busy, and refuses another
  press until it resolves.

### 6.2 Defaults are never empty

A default view, scope, tab or filter is chosen from the data so that it shows
something. "Since the review" leads only when something changed since the
review; a scope with no files is not offered. An empty section is not rendered.

### 6.3 Nothing shifts

- Variable text never moves a fixed edge. Give it its own track
  (`grid-template-columns: auto minmax(0, 1fr) auto`) or place it after the fixed
  controls, so a neighbour appearing or growing moves nothing else.
- Counts, times and line numbers use tabular figures and a minimum width for
  their largest real value (`min-width: 3ch` for three digits).
- A label that changes ("Stop" to "Stopping…") keeps the control's width: stack
  both labels in one grid cell and show one.
- Actions revealed on hover hold their space at rest (`opacity`, never
  `display`).
- **A surface opens at its loaded size**, in its first frame. What is known stands
  for real from then on: titles, tabs, labels, fields and buttons. A field that
  does not depend on the answer takes input while it is read. Only what is unknown
  waits, in its place.
- **Read before it is asked for, and keep what was read.** A surface opened again
  shows what it last showed and is read again in place. Nothing waits for an
  answer it does not show.
- **What the agents can do is their programs' to answer, and may take seconds.** A
  task is read, and a new one written, meanwhile. Only the model and access choices and
  the step that starts a turn wait, in their place, and no reason is stated before it is
  known.
- **A part whose size is not known yet draws no frame**, and what stands under it
  in its column comes with it. A list that scrolls inside a dialog has one height,
  whatever it holds. Choices that an answer may bring hold their space.
- An empty state, an error and its Retry stand in the loaded state's frame. A read
  the person did not ask for never adds a notice that moves the page: its failure
  takes the place of the reading's time.
- Content arriving above the reading position does not move what the user is
  reading.

### 6.4 One truth

Every surface reads a state from the same selector. A component never computes
a state on its own. When two surfaces disagree, fix the selector, not the copy.

### 6.5 Interaction behaviour

- **Single click selects, Enter or double-click opens.** A click never mutates
  data; that needs an explicit control.
- **Hover reveals, it does not relocate.** Actions that appear on hover occupy
  reserved space at rest so nothing shifts. No hover-only affordance may be the
  only route to an action — it must also exist in a menu or on the detail surface.
- **Input answers in the next frame.** A control shows its pressed state on
  pointer-down and keeps it while its action is pending; the action's visible
  result, or a stand-in for it, follows within 100ms.
- **What the person writes appears at once,** where it will stay, and its field
  clears. It confirms in place or stays, marked failed, with Retry and Edit;
  nothing the person wrote disappears without their action. Other local,
  reversible actions (rename, reorder, toggle) apply at once too.
- **One control per action.** An action that changes over time (send, then
  stop) is one control with states, a fixed footprint and its icon; its
  accessible name says the current state. Two controls never offer the same
  decision, and an icon control never turns into a word. A composer's field
  takes typing while work runs or a request waits; only the send control and
  its hint change.
- **Pending waits, then holds.** A pending mark, busy label, working line or
  placeholder appears only after `--motion-wait`, and once shown stays for
  `--motion-hold` unless content replaces it. It sits on the control or surface
  that waits, never as a global overlay. A busy control keeps its label and its
  width, and the other actions stay available unless they conflict with it.
- **Autosave settings, submit forms.** A settings row applies on change with no
  Save button and no toast. A form with interdependent fields submits explicitly.
- **Feedback lands where the action happened, once.** A sent message appears in
  the chat, Stop becomes stopping, an answered request closes its card;
  none of these also raises a toast. An error stands at the control or surface
  that failed until the person acts or its cause clears. A success toast is for an outcome the user
  cannot see from where they are — a commit or pull request created, a
  repository added, something archived — and an error toast for a failure with
  no surface of its own. One toast stands at a time, never over a control; a
  new one replaces it.
- **Selection survives** a refresh, a filter change, and a drawer opening; it is
  cleared only by the user. Scroll position is restored when returning to a list.
- **Tooltips are for names and shortcuts**, delayed 500ms, never for information
  needed to make the decision in front of you.
- **The arrow cursor everywhere.** A desktop app does not turn controls into
  links: no pointer hand on buttons, rows, tabs or cards. Text fields keep the
  text cursor and resize handles their resize cursor. `check:themes` refuses
  `cursor: pointer`.
- **Menus are one component.** Every menu, including a right-click menu, is
  `Menu` (or `ContextMenu` at the pointer), with submenus for a
  choice inside a choice ("Open with"). Menu rows are words; no app icons.
- **One primary action per surface.**

### 6.6 Status and progress

- **In a collection, state is a word, never a bare mark.** A column of coloured
  dots is unreadable; words are scannable. On task cards the word is a badge in
  the card's top-right corner; in the Inbox it is the reason line beside the
  tile; elsewhere it is ink. Nothing in a badge or a status word moves.
- **Activity is shown, not spun.** No spinner anywhere. Work in flight is a
  still half-filled circle (`StatusGlyph` "working") wherever its state sits —
  the lifecycle track, a status word, a run header. Motion is kept for the one
  line of live text on a surface — a chat's working line, "Reviewing" — which
  names the step it is on and takes a quick, quiet text sweep (`.tm-shimmer`, one
  pass per `--motion-sweep`) beside a ticking elapsed time. In a chat the working
  mark leads that line and sets the clock of the sweep (§12). Output is shown as it
  arrives, not when the page next reads the record. That time, and
  a finished turn's "Worked for", counts the work alone: while a question or an
  approval waits on the person, it does not count. The shimmer
  clears the glyphs with the text fill colour, so a label's own ink or a hover
  never paints over it; reduced motion leaves the words still in that ink.
  A surface read for the first time is its own layout from the first frame,
  built from its own components, and only what is known to come (§6.3). Bones
  stand only for data still on its way, and show after the pending delay, so a
  quick read never shows one. Bones sit one neutral step off
  their surface and breathe once per `--motion-pulse`, slower than live work,
  still under reduced motion; content replaces them in place. The region is
  busy and says "Loading" once; its bones are hidden from assistive
  technology. A pending button keeps its own icon and is marked busy;
  its label changes only when it has one ("Checking…").
- **A cause and its one step stand together**, on the thing that the cause holds
  up. A message that waits says why, and beside it stands the step that ends the
  wait.
- **One row closes each turn of a chat.** Its left side says what happens now,
  what went wrong, or offers Copy. Its right side has the changed files with their
  counts and opens the diff. The right side never moves. A turn without changes
  has nothing there: no result is not an error.
- **Finished work is one line that opens.** It names what was done ("Read 6 files,
  ran npm test") and leaves the changed files to the turn's last row. Work that
  runs shows its details at a fixed height, filled from the top. Its list holds every
  command that ran, one that only reads too, and says each step in the past. A step
  with another chat names it: Read “Tax for books”.
- **A checklist is read by its marks.** An agent's plan is the one collection
  whose state is a mark, because every checklist reads that way: shapes, not
  colours — a check for done, a dot for the current step, a ring for what is
  left. A word appears only on the step where a run failed or stopped. The plan
  never moves; the live words below it carry the motion.
- **A changed file is read by its mark.** Every list and head that names a
  changed file leads with one 13px mark (`FileMark`): a new file's is a file
  with a plus, a deleted file's a file with a minus, in the diff's own
  `--verified-ink` and `--blocked-ink`; any other file shows what it is (code,
  text, data, an image, a script, a lockfile, configuration) in its row's ink.
  The shape carries the fact, and the hue only repeats the diff's own; a rename
  says its old path in words where there is room for them, on the file's head.
- **One tone per unit, carried by one element.** Never tint the mark, the heading
  and the border of the same card. The badge or the status word carries it: the
  waiting tone when the user owes a step, the blocked tone when something
  failed, the accent while work runs, neutral otherwise.
- **One state, one word.** Task cards, the task page and every Tasks view read
  the same status function, so a state never has a second name on another
  surface.
- **The task page shows its lifecycle, not a pill.** Under the title, the board's
  four lanes read as a track in fixed words — Ready › In progress › Review ›
  Done — except where the task's phase is not its lane's stage: a backlog item
  reads Backlog, a canceled or archived task reads Canceled or Archived. Past
  stages are `--muted`, future ones `--faint`, and the task's stage is
  `--text`/500 with a glyph only when it needs the user, has failed, or is
  working (the still half-filled circle). Its status word
  is announced to assistive technology and stated in words by the Now panel. The
  track never repeats that word. The order is a decision the user owes, a broken checkout and
  recovery (an interrupted run included), work in flight, verified local and
  delivery evidence (a pull request's own progress among it), the agent review
  gate, then the phase.
  "Reviewing" means a review is running; once a pull request carries delivery,
  an absent or passed agent review is not the task's state — the phase is.
- **Derive progress from observed state.** Never invent steps, percentages or
  reasoning, and keep activity beside the work it describes.
- **Stale is one ribbon**, with the same wording wherever it appears: the evidence
  shown no longer matches the current diff, and here is the one action that
  refreshes it. A ribbon or a state word — never both.
- **Each status or error once.** A failed Design update is stated by its turn;
  the canvas repeats the reason only while its chat is hidden, and no
  footer repeats the header's status. Raw diagnostics sit behind a disclosure.

---

## 7. Colour and tokens

### 7.1 The rule

**A screen never contains a colour literal.** No hex, no `rgb()`, no named
colour, no ad-hoc `rgba()` — including in shadows, hairlines and SVG fills. Every
colour is `var(--token)`. If a value isn't a token, it doesn't exist yet: add it
to the token layer, in both modes, in the same change.

Appendix A is the binding element → token map. Consult it rather than reasoning
from the role names; if an element isn't listed, use its closest structural
equivalent there.

An undefined custom property does not warn and does not fall back — it computes
to nothing, so a selected row silently disappears while the markup still looks
correct. Any file that consumes these components ships the **complete** set,
never a subset trimmed to what it happened to need.

Theme colour is authored only in `tools/build-themes.mjs`, from six seeds per
theme and mode, and derived from them; how, and the floors it is held to, are in
`docs/design/THEMES.md`. Never hand-pick a value for one theme and never edit the
generated `themes.css` or `theme-tokens.json`.

### 7.2 Planes and heights

A person tells four heights apart: the window, the sheet, an object that rests on
the sheet, and what floats. Each has its plane, and a height above the sheet has one
shadow token that holds its edge, its light and its shadow.

| Token | Role | Its shadow token |
|---|---|---|
| `--ground` | the window: titlebar and icon rail | |
| `--panel` | a side list inside a sheet, folded code; on pages without parts a recess for records | |
| `--well` | code and read-only payloads | |
| `--surface` | the content sheet and side panels; in dark mode a dialog too | a dialog: `--shadow-modal` |
| `--reference` | facts beside the work (`Group`), on a page and in a dialog; between the sheet and an object in dark mode, below the sheet in light mode; no edge, no shadow | |
| `--card` | an object on the sheet: a board card, a framed list, the Now panel, a message field; in light mode a dialog | `--shadow-card`; a dialog: `--shadow-modal` |
| `--control` | what a person presses: a secondary button, a select in a settings row, the chosen segment | `--shadow-control` |
| `--overlay` | what floats: a menu, a search, a tooltip, a toast, a control over a scrolling page | `--shadow-pop` |

**What lies over its host** is not a plane but the theme's ink at an alpha, so it works
on every plane: `--field` where a person writes, `--hover`, `--press`, `--sel`. Never
use one of these to cover other content.

- **An object is a plane with its shadow token,** never an outline on the sheet and
  never a flat fill alone. It also takes `--light-card` as its `background-image`,
  the quiet light on its upper part in dark mode.
- **Not everything is an object.** A list that is the page has no frame: its rows stand
  on the sheet with a `--hair` between them. A side list, code, rows and the sheet itself
  take no light and no shadow. The frame of a preview has the shadow and no light: it shows
  another page, and on a plane that large a person sees the light as a gradient.
- **What a person presses is raised, what a person fills in is flat.** A button is
  `--control` with `--shadow-control`; a text field is `--field` without an edge. A select
  takes the look of what stands beside it: in a form it is a field like the others, in a
  settings row it is a control. A message field on a page is an object, because it stands
  on the sheet by itself.
- **No object in an object.** Inside a card, parts are divided by space or a `--hair`.
- `--bubble`, a person's words in a chat, is `--field` in light mode and `--card` in dark
  mode, without a shadow.

### 7.3 States

Ranked by weight: **selected > keyboard focus > pointer focus > active > hover.**
No state changes size, border width or position, and no state may exceed the
resting separation of the thing it is applied to.

| State | Treatment |
|---|---|
| hover | Ground and ink answer together, and words and signs too: the ink goes to `--text`, and the ground comes by one small step — `--hover` on a transparent row or button, `--field-hover` on a field, `--control-hover` on a control, `--card-hover` on a card. Never on a multi-line text surface (a single-line field lifts to `--field-hover`); never a shadow change; never another role's token. In a list both come and go at once, because a fade leaves a trail behind the pointer. Words in a line (a tab, a segment, a link, a disclosure) have no ground and answer with their ink; a label answers in its checkbox. |
| focus | Text surfaces: `--field-focus` fill plus the resting rim strengthened to `--field-edge-focus` — **neutral, never the accent hue**. Quiet, and it fires however focus arrived — including a plain pointer click. |
| focus-visible | Keyboard traversal only: adds the 3px `--focus-ring` halo. This is the one loud state in the system, and a mouse click must never produce it. |
| active | `--press` over the ground of hover or of selected, so it is always the strongest of the three. The primary family, whose fill is already ink, uses `--primary-press`. Hover rules set `background-color` and never the shorthand, which would erase the overlay. Words in a line press by ink alone. |
| selected | `--sel`: the ink over the host, two steps where hover is one (the generator refuses less than 2.5 L* between them), and without any hue. It keeps its ground under the pointer. A selection is not an object, so it has no edge and no shadow. The chosen segment of a track is a control. |
| disabled | `--field-disabled` fill and `--text-disabled` ink. **Never an opacity.** A disabled control lies flat: it loses its shadow, because it cannot be pressed, and keeps its fill, so it reads *inert* and not *absent*. A checkbox keeps its `--control-edge`. |

Inactive-but-enabled is expressed as **ink** — `--muted` text with no fill — never
as opacity on a full-strength row.

**Disabled is a fill and an ink, not a transparency.** Opacity fades the fill, the
glyph, the ring and the explanatory text in one move: a disabled secondary button
loses the very fill that identified it as a button, and its reason drops below
the readability floor. `--text-disabled` is solved to 3.5:1 so the control still
states why it is disabled.

**Hover answers exactly one question: is this clickable.** A surface that is not
itself the target does not get one. Text areas in particular: nothing happens
when the pointer arrives, the caret is the confirmation that matters, and
repainting an 88px composer on pointer-over is pure noise.

### 7.4 Ink

`--text` primary · `--text-soft` secondary prose · `--muted` the floor for small
text, metadata and placeholders · `--faint` labels that are never read as
sentences · `--text-disabled` the ink of a disabled control.

`--placeholder` is `--muted`: placeholder text is prose read before typing.
Never set small text below `--muted`, and never put prose on a status hue's base
value; that is what its `-ink` variant is for. Every ink is solved per theme
against every plane it can land on (`docs/design/THEMES.md`); never nudge one by
hand.

### 7.5 Lines, shadows and focus

- **Few lines, one job each.** At rest an object, a control and a field have no line of
  their own: their plane and their shadow token say where they are.

  | Weight | Belongs to | Examples |
  |---|---|---|
  | `--hair` | an **interior divider** — content continuing on the same plane — and the seam of two planes | rows in a list, a footer inside a card, the rail and a sheet |
  | `--field-edge` | the rim of a field; clear at rest, a 3:1 line under "more contrast" | input, textarea, a composer in a form |
  | `--field-edge-focus` | the same rim while the field **holds focus** | focused input, textarea, message field |
  | `--edge-raised` | a thing that is known by a line alone | the bar beside a quote, a review file in the diff |
  | `--edge` | a drawer's edge, a scrollbar's thumb, a resize handle | |

  `--control-edge` is an opaque 3:1 line for a control with nothing else to be known
  by: an unchecked checkbox, a radio, the track of a switch that is off.

- **Where the plane changes, no divider.** The plane already said it. Two lines within
  14px of each other means one of them is wrong.
- **Elevation is one token.** A component writes `box-shadow: var(--shadow-card)` (or
  `-control`, `-pop`, `-modal`) and nothing beside it: the edge and the light are inside.
  A rim added to it is a doubled edge. A hover never changes the height.
- **A person must see an object, never the effect.** If the light on a card reads as a
  gradient, or its edge as an outline, it is too strong. No glow, no blur, no coloured
  light, and no shadow in a colour.
- **More contrast.** With the system's setting every field, control and object gets a 3:1
  edge (`foundation.css`). A component that uses the tokens gets it without a rule of its own.
- **Focus, two treatments, and the loud one is keyboard-only:**
  1. Any focus on a text surface, including a pointer click, moves the fill to
     `--field-focus` and strengthens the resting rim from `--field-edge` to
     `--field-edge-focus` — the same neutral ink, one notch up, same 1px inset
     box-shadow. That is the quiet confirmation the caret landed; it is not a
     ring, and it carries **no hue**. On a message field it takes the place of the
     field's shadow, and the keys show no more there: a person writes in it all the time.
  2. `:focus-visible` — keyboard traversal — adds the 3px `--focus-ring` halo,
     where the job is to *find* the caret rather than confirm it. This is the
     only place the accent hue appears in a focus state, it sits **outside** the
     control, and a pointer click must never produce it. Like a line, the halo
     is accent at an alpha solved per theme and mode to clear 3:1 over every
     plane (§13); an accent seed that cannot carry it fails the build.

  The halo is a token, `--focus-halo`, and it **adds** to a control's resting
  shadow: a control writes `box-shadow: var(--shadow-control), var(--focus-halo)`, so
  focus never flattens it. A row inside a scrolling or clipped list, where an outside halo would be
  cut, takes `--focus-halo-inset` (2px, inward). A thread in the Review diff
  is a band across its file, so it marks the one jumped to or in focus with a
  2px `--focus-ring` line down its left edge, along the file's own edge, rather
  than a rim that would double the file's border. One mechanism: keyboard
  modality on `.app-shell`, never a workspace-wide copy.

  **The accent hue is not a focus cue on a resting control.** A coloured rim
  around whatever the caret happens to be in reads as an alert, not as focus: it
  puts the loudest colour in the theme on the most ordinary event in the app, and
  every field on screen competes with it. Hue on a control boundary is reserved
  for meaning that is *about the value* — `--blocked` for a failed field,
  `--waiting` for one under review. Retired: `--field-focus-line`.

  Buttons and other non-text controls show nothing from a pointer click and the
  halo from the keyboard. Geometry never shifts when focus appears. Heavy
  outlines and large borders during ordinary pointer interaction are a defect,
  not a safety feature: polished desktop apps do not do it.

### 7.6 Accent and status

`--primary` is the highest-contrast neutral (near-black on light, near-white on
dark) and belongs to the single primary action. `--accent` is the interactive hue
— links, focus, selection, one categorical dot. For text, use `--accent-ink`;
raw accent fails as link ink in low-chroma themes.

Status hues are `--waiting`, `--blocked`, `--verified` and `--idle`, each with an
`-ink` variant for when the hue sets **text**, and a `-bg` variant for the pill
fill. "Working" is not a separate hue — running work is the *active* state, so it
uses `--accent` / `--accent-ink` / `--accent-soft` and says so by name.

Five meanings, five treatments, no sharing: accent is interactive and running,
waiting is attention, blocked is failure, verified is success, idle is neutral
and carries no hue at all. Two hues that cannot be told apart are one hue — if a
proposed token would resolve to the same value as an existing one in every theme,
it is an alias, and it should be written as an alias or not at all.

### 7.7 Categorical hues (`--id-1` to `--id-6`)

Categorical hues identify a thing (a repo, an agent, a saved view). They carry no
state, and they are derived from the theme's `skill` seed
(`docs/design/THEMES.md`).

**These are graphic-only tokens.** They clear 3:1 against every plane they can
land on (measured floor 3.56:1) — enough for a dot, bar, or 2px marker, not for
text. A category label is `--text` or `--muted` next to its dot, never the id hue
itself. Assign by stable hash of the entity id so a repo keeps its colour, and
never reuse a status hue for a category or an `--id-*` for a state. Where an
existing product control persists an explicit category slot, as saved-view
markers do, map its six slots directly to `--id-1` … `--id-6`; do not reinterpret
the legacy slot names as semantic colour or status names.

### 7.8 Necessary distinction vs. noise

Before adding contrast, a border, a shadow or a tint, name the question the user
is asking at that moment.

| The user is asking | Answered by | Not by |
|---|---|---|
| Can I type here? | the field's quiet fill | a border, a hover |
| Can I press this? | a raised control | a grey fill with a grey outline |
| Is this clickable? | one hover step | a shadow, a colour change |
| Where am I? | `--sel` | a stripe, a bold border |
| Did that work? | one status tone, one carrier | a tint on the mark *and* the heading *and* the border |
| What is on top? | the plane and its shadow token | a brighter outline |
| What is this thing? | `--id-*` on a dot | a coloured label |

If a treatment answers none of them, it is decoration; remove it. If two
treatments answer the same one, one of them is noise. Use the lightest treatment
that works, and exactly one per question.

This cuts both ways, and the second direction is the one that gets missed. A
theme reads as a wireframe of near-identical grey boxes when contrast has been
spent on distinctions nobody asked about — a divider beside a plane change, a
stripe beside a pill — while the distinctions that were asked about, like *can I
type here*, went unfunded. The remedy is not more contrast. It is fewer, larger,
better-aimed steps.

### 7.9 Syntax colour (`--syn-*`)

Code in the Guide and the Diff is coloured by kind, so its shape reads before
its words. Three hues and a comment ink, quiet by rule:

- `--syn-keyword`, structure: keywords, and the attributes and keys that name a
  value (`--syn-attribute`);
- `--syn-string`, values: strings, numbers and constants (`--syn-number`);
- `--syn-function`, names: functions, types and markup tags (`--syn-type`,
  `--syn-tag`);
- `--syn-comment`, comments: the theme's ink at the 4.5:1 floor, upright,
  never italic.

Plain identifiers and punctuation are `--text`. The hues are the same in every
theme and stay clear of the status hues, so a coloured token never reads as a
state and a changed line's tint keeps its meaning; their lightness is solved on
the code planes and the diff tints (`docs/design/THEMES.md`). Code takes these
inks through `SyntaxCode` and its `tm-syn-*` classes, never a colour of its own.

---

## 8. Type and icons

### 8.1 Families

Two families, both named in the token layer as `--font-ui` and `--font-mono`:
**Instrument Sans** for the interface and **Geist Mono** for machine values,
each one variable file bundled with the app (`@fontsource-variable`, Latin and
Latin Extended; Geist Mono also Cyrillic and box drawing) and never fetched.
The platform faces follow in each stack as the fallback. Instrument Sans keeps
SF Pro's density (slightly narrower at 13px) with tabular figures behind
`tnum`; Geist Mono keeps SF Mono's x-height, slashes its zero and tells I, l
and 1 apart, and every Mac now renders code in the same face. A component
references the tokens and never a family name. Weights: **400 and 500** only
(`--w-medium`; the page title takes `--w-title`, also 500). The hierarchy comes
from size and ink, not weight. No 300, no 700, no italic outside quoted prose. `font-feature-settings:
"tnum"` on every number that sits in a column or updates in place, so digits
don't jitter. Nothing depends on a webfont having loaded to be legible.

### 8.2 Scale

Interface type is one sans; machine values are one mono. No third family.

| Role | Token | Size / weight |
|---|---|---|
| Page title | `--t-title` | 22 / 500 · `-0.02em` |
| Chapter: an intent of a walkthrough, read in order as a document | `--t-chapter` | 17 / 500 · `-0.01em` |
| Section heading | `--t-heading` | 15 / 500 |
| Panel title, control label | `--t-label` | 13 / 500 |
| What people read in a chat: messages, answers and the message field | `--t-read` | 14 / 400 `--text` on `--lh-read` (22) |
| Body, prose | `--t-body` | 13 / 400 — the body's own size, so text with no size of its own is 13, never the browser's 16 |
| Secondary, helper | `--t-help` | 12 / 400 `--muted` |
| Metadata, counts | `--t-meta` | 11.5 / 400 `--muted` |
| Group and section label | `--t-group` | 12 / 500 `--muted` |

Line boxes are whole pixels in single-line controls, rows, headings and code:
`--lh-meta` 16, `--lh-ui` 18, `--lh-body` 20 (13px text in a control or row, and a
15px heading), `--lh-code` 18 for code
in a chat and a diff, `--lh-read` 22 for a chat's words, `--lh-chapter` 24
for a chapter, and `--lh-title` 28 for a page title. Only multi-line
reading text uses the `--lh-prose` factor (1.55). A single-line control's height
comes from its height token, never from a line-height times a size plus padding.
The regular weight is `--w-regular` (400), never a literal.

Every label is sentence case. Nothing is set in capitals with added tracking: an
eyebrow in caps reads as a web template, and a group label is quiet because it is
small and `--muted`, not because it shouts.

**Nine sizes, and they are tokens.** A component sets `font-size: var(--t-label)`
and never a literal. A size that is not on this list does not exist: the reason
to name them is that an unnamed scale is not a scale, and the renderer had
drifted to 22 distinct sizes against a scale of seven. The chapter is the one
size added since, for the one surface read as a document: an intent heads a
stage of the walkthrough, and at the section heading's 15 it did not stand
apart from the 13px account under it.

**Times follow the system clock format everywhere** — "5:29 PM" or "17:29"
as the OS says, never a forced 24-hour clock or a zero-padded hour; a date is
added ("Oct 10, 5:29 PM") where the time alone could mean another day.

**Mono is for strings the user copies or compares character for character** —
branches, commit hashes, paths, commands, payloads, token names. Model names,
counts, dates, durations and setting values ("Ask me", "Low") are set in the
interface face: a column of monospace values reads as a terminal, not as an app.
Mono never sets prose, labels or buttons.

Never centre a paragraph. No word stands alone in a last line: the page wraps prose and titles so (`foundation.css`). Truncate with ellipsis
and keep the full value in `title`; never wrap a machine value mid-token.

### 8.3 Icons

**One set, drawn for this app.** `Icon` draws every icon from its name and its size
(`iconSet.ts`). An idea has one drawing in the whole app; a state changes its color or its
direction, and never its shape. Never add an icon package, an emoji, a glyph from the mono
font, or a drawing in a component. When words beside an icon already say it, drop the icon.

**The language.** Each icon shows a real thing with its own outline: a tray, a board, a pen
nib, a tree, a pair of glasses. No trick repeats from icon to icon. They share only the
line, the softness of the corners, the height and the amount of detail:

- The large drawing has a grid of 20 units and serves 16 and 18. An object reaches from 3
  to 17. A frame is 15 wide and 14 high with corners of 3; a page is 11 wide with corners
  of 2.3. A round thing goes a little past the height, because a circle looks smaller.
- 12 and 13 use a small drawing on a grid of 16, where an object reaches from 2.5 to 13.5.
  Only a plain drawing works at both sizes and needs no small one.
- Ends and joints are round. Two parts that meet leave a gap of about 1.5 units.
- A sign (a cross, a check, an arrow) has its own size. At full height it looks too big.
- Only Stop, dots, the sheet in the Inbox and the marks inside two state rings are solid.
  A state is one ring with a sign in it.
- Never a letter, a sparkle, a robot, a gradient, or a pen for Edit: a pen is a Design.

`iconSet.test.ts` measures each drawing: inside its box, in the middle, and at its height.

Sizes **13 / 16 / 18**, 12 only for a glyph inside a 16px mark, matched to the row they sit in (13 in compact rows, 16
everywhere else, 18 on the rail). **One line at every size:** `--icon-line` is 0.92px, 1px
on the rail, and 1.1px on a screen where that is less than one pixel. A component states the
size and never a `strokeWidth`; a style never sizes an icon, because the line follows the
stated size.

**Ink.** Beside words an icon takes the ink of its row. Alone, on the rail or in an icon
button, it is `--text-soft` at rest and `--text` on hover, open or current: a fine line looks
lighter than words in the same ink. Color says something or is absent: `--waiting` where the
person is needed, green for new and done, red for deleted and failed. A drawing marks the part
that takes the color (`tm-icon__mark`), and the place gives the color.

**An agent has its name and no mark.** This covers the field, the model
menu, side chats, the list of chats, and an agent in its role, such as the reviewer. In the model menu an agent's name is a
quiet heading, and its models stand under it at the same left edge. Where only a
model stands, its name is enough. Where two agents offer a model of the same name,
the agent's name follows it: "<model> in <agent>". The accessible name always has
both.

**Agents' marks, the one exception.** The list of agents (Settings › Agents and the
first setup) leads each name with that agent's own mark (`Mark`), because
there a person looks for the company that makes it. Every agent has one, or the app
does not compile. They are the owners' files, unmodified: never recoloured, cropped
or redrawn, and in one ink where the owner publishes one
(`src/renderer/assets/provider-marks/README.md` records each source and its rules).
A mark sits in an icon's 16px box, centred on the name's line, 8px from the name, on
no tile, each at the same optical weight, so all names start at one edge. Everywhere
else an agent's name stands alone.

Icons are decoration next to a label and information when alone: an icon-only
control carries an `aria-label` and a `Tooltip`; a native `title` is not a
tooltip. Optically centre against text
rather than aligning boxes. An icon sits 6px from its label inside a button,
chip or trigger, and 8px from a block of text in a row or a disclosure label.

A glyph inside a 16px mark (a checkbox's check, the diff's comment "+") is 12px,
so it lands on whole pixels; a mark always sits in a hit area of at least 24px,
its label's or a 24px wrapper's.

---

## 9. Spacing, radii and geometry

Use the shared spacing and geometry defaults below, and place everything on the
lines of §9.2. Keep spacing within a group smaller
than spacing between groups. Give containers consistent internal padding,
including expanded and error states. Place actions beside the content they affect
or in its established footer. Add a container only when it communicates a
meaningful grouping or boundary.

Spacing comes from one scale: **2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48**.
10 is for compact controls only: composer toolbar buttons and
textarea padding. A value off
it is drift, with two exceptions: one pixel less beside a 1px border or ring,
which keeps the visual distance on the scale, and a value derived for alignment
(an indent equal to a 13px icon plus its 8px gap, say), commented where it is set.

| Thing | Padding / gap |
|---|---|
| Card | 12 pad, 6–8 internal gap |
| Panel / settings block | 16 pad, 16 row rhythm |
| List row | 10 horizontal, as in a menu |
| Sheet | 16 pad |
| Between cards | 12 |
| Section separation | 24–32 |
| Rows, buttons and signs whose grounds can be lit beside each other | 2, and 4 from a height of 36; none in a menu, where one row is lit at a time |
| A box and the message field under it | 8 |

Radii are tokens, not literals, and each step has one job:

| Token | Radius | Used for |
|---|---|---|
| `--r-2xs` | 4 | keyboard keys, checkboxes, tiny inline marks such as the diff's comment "+" |
| `--r-xs` | 6 | badges, menu items, list and index rows |
| `--r-sm` | 8 | buttons, fields, icon buttons, rail items; review files and everything in the diff |
| `--r` | 10 | menus and anchored popovers |
| `--r-md` | 12 | sheets, side panels, cards, composers, tables, a floating side sheet |
| `--r-lg` | 14 | modals |
| `--r-pill` | 999 | counts, dots and radios |

Floating surfaces: a tooltip is `--r-xs`, a toast `--r-sm`, a menu or popover
`--r`, a modal `--r-lg`.

Concentric things step inward; never nest equal radii. A corner follows the
smallest height its element can take: anything that can be shorter than 40px, such
as a review file collapsed to its head, takes `--r-sm` or less, because a 12px
corner on a row that short reads as a pill.

Nested corners follow a formula: the inner radius is the outer radius minus the
inset (and minus a border), rounded down to a token and never below `--r-2xs`;
when the inset is as large as the outer radius, the inner element takes its own
role's token. So a 28px icon button is `--r-sm`, a 24px one `--r-xs`, and a
segment in its track `--r-xs`. A full-bleed child (a row, a head, a band) has no
radius of its own: the container's clip rounds it.

**Sticky heads in rounded containers** are square, paint the host plane, own
only a bottom `--hair`, and take their corners from the container's clip at
rest. Their `top` is the negative of the scroller's top padding, so they pin
flush to the scrollport and never show content above or beside their corners.

**Edges over painted children.** A container whose children paint an opaque ground
to its edges (tinted diff rows, a sticky head) draws its edge as a 1px border with
`overflow: clip`, never as an inset ring that its children cover. A row that only
answers the pointer lies over its host (§7.2), so the edge shows through it. A child
never redraws the container's edge; it marks a division with a `--hair` seam.

Heights are tokens too: `--h-control` 32 on a decision surface, `--h-toolbar`
28 for toolbar and compact buttons, `--h-icon` 28 for an icon button,
`--h-compact` 24 inside a row; `--h-row-dense` 28, `--h-row` 36 and
`--h-row-tall` 48 for rows; `--h-bar` 40 for a toolbar under a head; `--h-head`
48 for a head (§3). Never mix two heights in one row. Hit targets never
below 24px on desktop, 44px on touch.

Writing `border-radius: 9px` or `height: 36px` is the same class of error as
writing a hex colour: it is a value the system already has an answer for.

### 9.1 Fixed geometry

These are settled. Use the value, don't re-derive it.

| | |
|---|---|
| Zoom at the first start | 1.25, 1.5, 1.8 or 2.16: the step at which a full window shows about 1440 × 810 of the layout, so 1.25 on a laptop and 1.8 on a 2560 × 1440 screen. The window opens at 1152 × 720 and never goes below 880 × 576, both of the layout |
| Titlebar | 44 tall (`TITLEBAR_HEIGHT`), shares the ground with the rail; on macOS the window buttons stand on the center line of its signs and in the middle of the rail |
| Rail | 56 wide, icon-only, permanent; 36px items |
| Content sheet | inset 8px from the window's right and bottom edges, `--r-md` |
| Secondary list column | 268 default, resizable 220–360 |
| Workspace / panel head | 48 tall |
| Toolbar under a head | 40 tall (the Review bar) |
| Page gutter | 24 at minimum width · 32 wide; the room of a scrollbar is part of it, so what scrolls ends on the line of what does not (`--tm-gutter-end`) |
| Reading column (settings, prose) | 880 max; tables and lists go full width |
| Row | 28 in indexes and menus · 36 in content lists and table heads · 32 in the list beside a page · 48 two-line, settings, Inbox and table rows |
| Button | 32 tall with 12 horizontal pad and 64 min width; 28 tall with the same pad in a bar, a chat and a table; 24 with 8 on a line of words |
| Icon button | 28 square (24 compact, `--h-compact`), 16 glyph (13 compact) |
| Single-line field | 32 tall, 12 horizontal pad, value text 13/400 on `--lh-body` (field-style triggers and chips too) |
| Textarea / composer in a form | 88 min body plus the 42 toolbar, 10–12 pad, text on `--lh-body` |
| Message field of a chat | one line at rest, grows with its text to 320 (40% of a low window) |
| Menu | 240 wide, 288 for choices, 400 for commands and files, under a field as wide as the field, 4 inset, rows 28 (4×10 padding around a 20 line; a two-line row grows) |
| Pane status footer | 28 tall, 16 side pad |
| Floating control (jump to latest, new responses) | 28 tall, `--r-sm`, `--overlay` with `--shadow-pop` |
| Modal | 440 a question · 640 a form · 880 a file, or New task expanded (remembered) · 520 Find |
| Side panel | 380 docked, resizable 320–560; floats over the content below a 560px content floor |
| Settings section list | 212 |
| Review index | 264 (224 when the task page is 1036 or narrower: the minimum window, or a docked side panel) |

Widths are the design intent, not a hard cap: a panel may be resized by the user,
but it opens at these values and never below the minimum.

### 9.2 Lines

- **A page has one left and one right line,** its gutter. Title, tabs, bars, content
  and foot stand on them. What stands beside a list begins one gutter after it.
- **What has a ground stands on a line by its edge, everything else by its ink:**
  words by their letters, a sign by its drawing (`--air`). A control without a ground
  at rest ends its line with its words or its sign, and its hover ground hangs over
  the line (`--p-hang`).
- **In one column all grounds share an edge and all words share another.** The first
  thing in the column stands on the page's line.
- **A thing has one inset, the same at both ends:** 16 in a panel, 12 in a control, a
  card and a file, 10 in a row of a list or a menu.
- **Words after a sign start on one line.** A 13px sign takes the place of a 16px one.
- **Words of two sizes in one group share a baseline.** The box of a small word has the font
  of the larger ones, and only the words in it are small (`.p-small`). Signs and controls
  beside them are centered.
- **The title bar belongs to the window:** its last control ends at the sheet's edge.

---

## 10. Components

A page is made of parts. They live in `src/renderer/parts`, and only they draw. A page puts them
together and passes data and actions: it has no element, class, style or stylesheet of its own. A
component with logic, such as a menu of models, does the same.

- **The set is closed.** `docs/design/PARTS.md` lists each part, its properties and their values,
  written from the code (`npm run write:parts`). `npm run dev:renderer` shows each part with all its
  states, in both modes and the four themes, at `/src/dev/parts.html`.
- **The place decides.** A container says how high its rows and controls are, and whether a plain
  step has a ground (`place.css`). A part has no option for its size, so no page can choose a wrong
  one. The size of words is a role that the page names (`Text`).
- **Three questions decide the ground of a thing.** The first yes counts. Does the person act on it,
  or set something in it? It is raised: `Card`, `Composer`. Is it reference beside the work, or a
  list of places? It is quiet: a `Group` on `--reference`, a `SideList` on `--panel`. Did a program make it? It is output: `Code`,
  `Diff`, `Frame`. With three times no it stands on the page: `Section`, `Text`, `Quote`, `Field`.
- **No box in a box.** A `Card` and a `Group` hold no other box. A form with fields stands on its
  page or its dialog, because each field has a ground already. A list of settings is one `Card` with
  rows, each with a name and at its end a state, a switch or a small control. Output can stand in a box.
- **The steps of a card stand under its text.** Its place gives the side: at the left on a page, with
  the main one first, and at the right in a chat and in a dialog, with the main one last. Why a step
  waits stands beside the steps, once.
- **Something new needs two places** that the parts do not answer. The part, its line in
  `src/renderer/parts/set.json`, its example on the reference page and its use come in one change.
- **Find an element by its role, its name or a reference.** Where none tells it apart, mark it with
  `piece` and find it by that, in the code and in a test, never by its class.

`npm run check:themes` holds these rules. Pages written before the parts still draw for themselves:
`tools/design-baseline.json` counts those places, and the count only goes down. A page that is
converted loses its old classes and styles in the same change. Until then its shared classes and
components are these. Use the shared one for equivalent content, and never build a local copy.

- Controls: `Button`, `IconButton`, `Link`, `Field` with `TextField` or `Select`, `Checkbox`
  (`Checkboxes` for any number of a few), `Swatches` for a color, and `Segmented`. A `Field` that is a
  `group` names several controls. No page draws one, and `SendControl` sends and stops.
- Menus of steps: `Menu` (`ContextMenu` at the pointer). Choices: `Select`,
  or a `Picker` where the control is not a field, both on `ChoiceList`; `SelectList` where a
  choice is made by reading them all, such as an issue; `Segmented` for a few. The parts of a page: `Tabs`.
- Heads: `PageHead`, `PanelHead` and, for the name of a group, `SectionHead`. Search: `SearchField`. On or off:
  `Switch`, and the native checkbox in a form.
- States: `State`, and `Chip` and `StateWord` until their pages are converted. A place that holds nothing: `Empty`. A line that opens what is under it: `Disclosure`. Comparable lists: a `Table` in a `Card`. Dialogs: `Dialog`, and
  `ConfirmDialog` for a question; `DialogFrame` only for Find. A choice of what the dialog asks for
  stands in place of its title (`views`), as in New task.
- Settings: a `Page` with its places in a `SideList`, one `Section` for what is chosen there, and in it a `Card` with a
  `List` of `Row` (`SettingsList`). A row that opens has `opens`.
- Facts to read, a name and its value: `Fact` in `Facts`.
- A page in a page, such as a task's preview: `Page` with a `label`. Its bar is its head and stands over its
  tabs, and each tab keeps its `TabPanel`. The tools of what a tab shows are a `Line` with `tools`.
- Chats: `ChatView` with a `ChatHost`, drawn with `Thread`, `Turn`, `Bubble`, `Prose` and `OpenLine`;
  `SideChat` holds one in a `Pane`, docked or floating. A Design uses the same ones (`ChatField`,
  `RequestCard`, the turns).
- What waits for the person's answer, above the field or in a proposal: a `Card` that `waits`.
- A chat's field: `ChatField`, a `Composer` with `ModelMenu`, the access menu and `SuggestMenu`. What
  waits over it stands in a `ComposerStack`.
  Forms: `Composer`, with the chips (`ModelMenu`, `AccessMenu`,
  `AgentProfileSelect`).
- Activity: `StatusGlyph` "working" is still; live text takes `.tm-shimmer`.
  Never a spinner. A first load: `Skeleton` around the surface's own layout,
  with `Bone` where its content goes and `RowsSkeleton` for a list. What only
  stands in takes `.tm-wait`; a panel of unknown size, `.tm-unframed`; a part
  that holds back what is under it, `data-reading` in a `.tm-flow` column. The
  last answer to a read: `useKept`.
- Entering and leaving: `Presence` around a surface its parent shows, or
  `usePresence` where the surface owns its open state.
- Notices: `Notice`, and `ActionError` for a step that failed. Under a field: `FieldError`.
- Agents: their name. `Mark` only in the list of agents (8.3).
- Expand: `ExpandToggle`, at the end of a surface's head and before Close
  (named Expand and Collapse, or what it shows when the
  head's disclosure already owns those words), ⇧⌘F. Escape collapses before it
  closes; the surface keeps its expanded state only where it is an arrangement
  (New task).

**Which container.** Pick by what the content is, and use exactly one:

| Content | Container |
|---|---|
| Items compared against each other | a `Table` in a `Card` |
| The one step the sheet asks for | the Now panel, the sheet's only object |
| Reference or record content | an inset group on `--panel`, no ring |
| The story: request, result | a flat section, a quiet label then content |
| Code and raw payloads | a `--well` |
| A warning or error inside a surface | a notice in its tone |
| Something the user wrote | the `--field` plane |
| A unit with mixed content that stands alone | a card |

A list of cards is almost always a list of rows wearing costumes.

**One drawing of each part.** A part has its stylesheet beside its component, and it names only
the classes that this component sets. A page places a control, and never gives it a height, a
padding, a fill, a corner or a type size. If a place needs something else, the part learns it, for
everyone. `npm run check:themes` refuses a native select, a search field, a menu, a list of choices
or a button class of a page's own, and a page's style that draws a shared control.

**What a page's own things stand on.** `surfaces.css` says it for the classes that are left: the
ground, the edge and the shadow, by their kind. Beside it only the parts name a plane, an edge or a
shadow (`npm run check:themes`), so a theme changes one place.

**Buttons: three looks, and the place does the rest.** `main` (`--primary` fill, `--on-primary`
ink; one per surface), plain, and `danger` (soft tint, never a filled red block). Choose the
look by the step's priority, not by whether the button contains an icon or a label. The place gives
the height and the ground (`place.css`):

| Place | Height | A plain step |
|---|---|---|
| A page, a dialog, a card, a list of settings | 32, label 13/500 | has a ground: `--control` with `--shadow-control` |
| A chat, a table, a row with more than words | 28, label 13/400 | has a ground |
| A head, a bar, the tools of a field, a notice | 28, label 13/400 | has none until the pointer |
| A line of words | 24, label 13/400, sign 13 | has none until the pointer |

So a row of steps never mixes two heights or two kinds of ground. A step inside a sentence or a line of
facts is a `Link`: words with a quiet underline. An `IconButton` has a 16px sign in `--muted`, 13 on a line of words, and its label
is its tooltip, never a native `title`. A control that shows
a value in a row of tools is a chip (`Menu`, `ModelMenu`): the value, then a small chevron,
and no fill until the pointer. Every button settles to
`scale(0.97)` while pressed, and holds it while its step runs: a busy control is
marked busy, never disabled, and refuses another press (§6.5, §12); a menu
trigger does not, because its menu is already open beside it.

All looks are **one geometry with different fills**: same height,
same padding, same radius, same minimum width, so a pair aligns to the pixel.

**The chosen segment is a control** (`--control`, `--shadow-control`) in a flat track
(`--field`). The track has no edge.

**States must not move geometry.** Size, padding, border width and radius are
identical across rest, hover, active, focus and held — only fill, ink and
shadow change. A held control says why once: `Steps` and a dialog's foot say it beside the steps, and
elsewhere its tooltip does, which the keyboard reaches because the control keeps the focus. When
there is nothing to act on, hide the action instead (§6.1).

**Fields.** A quiet fill (`--field`) without an edge, at least 2.5 L* from its host on
every plane. Single-line controls are
`--h-control` tall with `--r-sm`. Hover lifts to `--field-hover`; focus per §7.5
— `--field-focus` fill and the neutral `--field-edge-focus`, never an accent border; placeholder is
`--placeholder` (= `--muted`). Label above at `--t-label`/500, help text below at
`--t-help` `--muted`, error text replaces help text and carries `--blocked-ink`.
Never rely on placeholder as the label. `Field` ties the name, the help and the error to its control.

**Text areas take no hover fill.** Nothing happens when the pointer arrives and
the caret is the real confirmation; a multi-line surface repainting under the
mouse is the noisiest thing a quiet app can do.

**Chats.** The result leads the page. Messages are chronological, and who said
something is read from its place: the person's words stand at the right on
`--bubble`, the agent's words run down the column without a frame. A name appears
only where more than one person or agent could be meant. Steps, plans and
diagnostics are one quiet line each, which opens. A finished answer ends in the
turn's last row, never in the word "Completed". That row holds Copy at the left and the
files at the right; what else an answer can do is in its right-click menu, and for the
last answer in the menu beside the chat's name. Between the last line of a turn and
the next message there is one distance, whatever that line is: under an older answer
Copy takes no room and shows in that space with the pointer or the focus. A step opens
only where it has more to show than its line: the command, its error or its output, as
one `--well` block divided by hairlines. A step that the person refused reads "Declined",
and never as done or failed.

**Requests.** A card that asks is a raised card as any other. The still mark in `--waiting` stands before its
title, whose words are in full ink, and nothing else in it takes that tone but a warning. Every one ends the same way: actions at the right,
declining first and the accepting one last. While the app asks for a decision,
only the accepting button is filled. Answers that hold for longer than this once are a menu
before the others. In a low window the card scrolls, and the field stays in view. A provider's own options are put in that
order too. A question with choices takes one press; Cmd+1 to Cmd+9 press them from
anywhere in the chat, and the field below takes any other answer. A form of
several questions says how many are answered beside its button.

**The message field.** One line at rest, or three where it begins the work and stands alone on the page, an object on the sheet (`--card`,
`--shadow-card`), with no line inside. It takes text in every state. Its button is an arrow, or a square while
the agent works and nothing is written; it has no words and is never the filled
button of the page. Enter sends, and Shift+Enter makes a line. While an agent
works, Enter gives the message to its next step, and Cmd+Enter keeps it until the
turn ends. The field's menus stand 6px clear of the whole field, above it, or below it
where a list has more room there, and never cover its text. `/` lists commands by what they do,
with the command at the right; while that list is open the arrow is quiet, because Enter takes
the command. Waiting messages stand above the field on its ground, each under its cause, and
beside the cause the one step that ends the wait.

**Composers in forms** (New task, a new Design) are one more field and take the
field fill like the inputs beside them. One toolbar anatomy
(`Composer`): Add files, a plus as an icon button with a tooltip, then
the chips — model (`ModelMenu`), access (`AccessMenu`, which holds
network access too), profile (`AgentProfileSelect`, shown only when profiles
exist) — then the reason sending is blocked when it is, then the actions. The same
chips outside a composer sit in a `.tm-chip-row`. No other hint (§5).

Every field keeps its words, its files and what they point at through navigation and a
failure, and a chat's and a Design's also through a restart. Sending empties the field at
once. A message that takes longer to arrive stands above the field under "Sending". One
that did not arrive stands in the field again, with the reason under it.

**Counts and state words.** A count is quiet text beside what it counts, with tabular
figures, never a pill. A state at the end of a row or a head is a `StateWord`: 12/400 in
its tone. Alone on its line, or on a card, a state is a `Chip`. A key is quiet text beside
the words of its step (`kbd`).

**What opens.** A line opens what stands under it: `Disclosure`, 24 tall, the chevron before
its words and a count after them. A whole row opens as in Settings, with the chevron at its
end. `DisclosureChevron` is the one chevron that turns.

**Empty places.** `Empty` stands where the first row would: as high as that row, on its
text edge, never centered, with at most the one step that fills it.

**Files.** One file is one tile, 48 tall, `--press` on `--r`: its sign, its name and one fact
of it (how long pasted text is, or its size). A picture is the picture itself, 72 by 48, and
its name is in the tooltip. A press opens it. While a message is written, each tile has a
close button in its top right corner.

**Drop targets.** A surface that takes dropped files shows it while a file is
over it: `--field-focus` fill and a 1px `--accent` line, the composer's
treatment, easing at `--motion-fast`. It is the one place hue marks a control's
boundary for something other than its value, because the drop is about to set
the value.

**Notices.** One notice for a warning or an error inside a surface: a tinted field in
its tone, 8px 12px, `--r-sm`, 12/400, its one step at its end in its ink, and the
words behind it under Details. It has no margin: its container's gap places it. A page's own
stands on the page's text edge; one under a bar runs from edge to edge and is square.
A field's error is text in the place of its help, because it belongs to the field. Red
says that something failed, amber that something needs the person's eye.

**Wells.** A code or payload block is `--well`, `--r-sm`, mono `--t-meta` on
`--lh-meta` at 400, padded 8×12; inline code is `--r-2xs`. The code
of an answer is read, so it is `--t-help` on `--lh-code`. A well that is itself
a working surface (`Log`) is `--r-md`. A `Log` follows its end until the person scrolls away, and
takes up to four programs beside each other. `--well` holds code and raw
payloads (commands and their output, JSON, protocol messages, logs), never
notices, metrics, prose, or structured records that render as fields.

**Quoting provider text.** An agent's own words, quoted, sit behind a 2px
`--edge-raised` rule with 12px padding, attributed above.

**Cards whose head paints to the edge** (a summary band, a sticky head) draw
the card's edge as a 1px `--edge-raised` border with `overflow: clip`, per
"Edges over painted children"; every other card is an object (§7.2).

**Badges.** A state word on a 12–14% tint of its tone (`status-pill`, the
`Chip` component): 20 tall, `--r-xs`, `--t-meta`/500, 8px side padding and a 6px
glyph gap, no border, no dot, and nothing in it moves. One size everywhere. A
neutral label (a source, a kind) is the same shape on `--field` with `--muted`
ink.

**Key and value lists** to read (`Facts`) have no lines and no frame: 28 a row, the names
in one column as wide as the longest, the values in the next, and what belongs to a value in
quiet ink under it. A value is cut at its end, or wraps where it has to be read whole.
**Rows of a framed list** are 48 tall, with one line, with two, or with a 32px control.

**Tables and comparable lists.** One raised card holds the list and is that list: a `Table`, a list of
settings, or the Inbox. It is an object (§7.2) at `--r-md` with `--hair` dividers and 48px rows that take
`--hover`, with a 36px header in `--muted` `--t-help` where it has columns. In a table the name takes the room
that the facts leave, a menu shows with the pointer or the focus, and numbers stand under each other by their
last digit. A settings row is never a card.

**Tooltips.** The `Tooltip` component (Radix) in the float's frame
(§7.2): 500ms before the first, instant between neighbours, the name and an
optional shortcut, never information the decision needs.

**Segmented vs menu.** Segmented for 2–4 options whose labels fit on one line at
the narrowest width the container reaches; a dropdown for anything longer or
open-ended. A wrapping segmented control is a bug. `Segmented` is the one: one stop for
Tab, the arrow keys choose, 32 tall where a decision is made and 28 in a bar. It is a group of radio
buttons for a value, and with `panel` a list of tabs for a view. A choice that is held takes the focus and says why.

**Menus.** Every menu, select and list of suggestions is one panel (`tm-menu`):
`--overlay` with `--shadow-pop`, `--r-md`.

- One inset of 4px on all sides. The highlight fills a row inside it, and its corner is
  the panel's corner less the inset.
- One left edge for all words: rows, group labels and the search. An icon stands
  before the words in every row of a menu or in none.
- One highlight, which the pointer and the keys share, one neutral step above the
  panel. What is chosen has a check at the right edge and no fill. A list opens on it,
  and it is always in the list.
- Rows are 28 tall. A quiet note, such as a command or a shortcut, ends at the right
  edge on the same line.
- Groups of one kind are parted by space and a quiet label. One hairline, from edge
  to edge, parts things of another kind, and a menu rarely needs a second.
- A list whose length has no end (models, repositories, branches) has a search on top
  once it holds more than 12 choices: only words, with a line under them. In every other
  one, typing goes to the row. The panel keeps its width while the
  person searches.
- A long list shows what most people pick first, in the order its source gives, and
  the rest behind one quiet row ("More models"). The search finds all of them.
- A setting that belongs to the choice, such as the effort of a model, is one row under
  the list: its name, what it is now and an arrow to its own choices.
- A switch says On or Off at the right edge.
- The scroll bar lies over the inset, quietly, while the pointer is in the list, and a
  list that goes on fades at that edge.
- What cannot be chosen says why in place of its note. The destructive step is last.
- Escape clears the search, then closes. The focus returns to the control at once.

**Selects.** In a form a select is a field that shows its value: it fills the width and has the
fill, the hover and the focus of the text fields beside it. In a settings row it is a control
(§7.2) and as wide as its widest option, so a choice moves nothing. The row decides the look,
never the screen. Its panel is as wide as the field or as its longest option,
stands on one of the field's edges with its words on the field's words, and shows eight rows
at most.

**Search.** The search of a page is a quiet field without a rim; its placeholder
names what it searches. Focus is one step lighter with the caret. Escape clears it
first and then leaves it. In a box over the page the box is
the field: the search has no ground in it, and the box alone closes it.

**Settings row.** A setting is a row, not a card: its name at the left, its control at the right,
and an optional line under the name, which also says why it cannot work. Rows are separated by `--hair`
in one raised card. The name is `--t-label`/500 and the line under it `--t-help` `--muted` on every
page; controls in a row share `--h-control`, so a button beside a select is a full-height button. In a
narrow place the control gives way and the name stays whole. A page that is unavailable says so in one
muted line where its rows would be.

**Drawers, modals, sheets — pick by interruption cost.** A drawer for detail and
editing alongside the list (right edge, full height, dismissed by Escape, a click
outside, or the same control that opened it; the list stays live behind it and
selection follows). A modal when the app genuinely cannot proceed —
confirmation of something destructive, a short blocking form — or for focused
creation such as New task: 640 wide, anchored near the top so a changing height
never moves its header, dismissed by Escape, Cancel or a click
outside, with the draft text kept. A page for anything a user might link to,
bookmark, or spend minutes in. Never stack two
modals; never open a drawer from a modal. A modal is `--dialog` (white in light mode,
the sheet's plane in dark) with `--shadow-modal` over the scrim, `--r-lg`, and enters with
the modal motion (§12). Its anatomy is a title, at most one paragraph, the
content, and the actions; no icon tile beside the title, because the title
already names the act. The content scrolls between the head and the foot. The
button that closes it stands first in the foot, and the head has a close button
only where there is no foot. Why its step did not go stands last in the content,
and why it waits at the start of the foot. A character count appears only near the limit.

**Destructive actions.** Prefer undo over confirm. Confirm only when the action
is unrecoverable, and then name the object in the button ("Delete branch", not
"OK") and put the cancel first.

**The step of a section** ("Open conversation", "Open review", "View diff") is a
small ghost button at the end of its heading's line (`SectionHead`), and its
words end on the section's edge.

**The list beside a chat** is one component (`useListFrame`, `ChatList`) for chats
and Designs. The page gives it the rows and what its host does with them; what only
that page has stands beside it.

- A row is one 32px line: the name, and at its end one word for its state. Working,
  Waiting and Failed are in `--muted`. New gives the name full ink. Only a row that
  needs the person has a second line, in `--waiting-ink`, that says what for ("Asks
  to run npm install"). There is no logo, badge, count or time in a row. A long name
  ends in "…" and shows whole in its tooltip.
- The groups are Needs you, Pinned in the person's own order, then the rest by time
  or by repository. The first of the rest carries the one quiet menu that chooses.
  Each group folds; its sign shows on hover and while it is folded. Archived is one
  row at the foot, and opens those rows in the list's own place with a search.
- **A row never moves under the person.** While the pointer or the keys are on the
  list, every row keeps its place and changes only its word. The person's own step
  shows at once.
- The steps on a chat are defined once (`useListSteps`) and stand in the row's menu,
  under a right click and in the title of the open chat, each with its keys. The
  row's menu takes the place of its word while the pointer is there. With several rows
  chosen, each step names how many it is for ("Archive 3 chats").
- Archive takes the row away at once and offers Undo. Delete asks first, and says what
  goes and what stays. What the host refuses comes back to its place, with a notice.
- An empty list, one that loads, one that cannot be read and a search without a result
  are each one 32px line in the list.
- Cmd+B opens and closes the list, and the sheet moves with it in one movement of
  `--motion-modal`. Below 1000px the list lies over the page. Its width, order, folded
  groups and state are remembered.

---

## 11. Layout and shell

### 11.1 Layout archetypes: pick one, don't blend

1. **List + detail** — the default for any collection. Rail, list column, detail
   pane or drawer. The list keeps its own scroll and selection.
2. **Single sheet** — one subject, full remaining width, own header. For a task,
   a run, a document.
3. **Settings** — the sheet holds its own section list (212px, title on top)
   beside an 880 reading column of tables and `--hair`-separated rows (§10).
4. **Workspace** — a persistent working surface with its own toolbar and one
   focused artefact; side panels are collapsible and their state persists per
   user. Design review is this archetype: the artefact holds the centre at full
   height, context collapses, and nothing about the shell changes when you enter
   or leave.

Every page has exactly one header: title at `--t-title`/500, at most one line of
context under it in `--muted` (only when it says something the page does not),
actions right-aligned on the title line. A collection's views are tabs under
its title — the Tasks page shows All, Running, In review, Done, then saved
views with their marker and a control that adds one. No breadcrumbs (the
rail is the location), no duplicate title inside the body, no tab bar that
repeats what the rail already says. A task's context line is its lifecycle track,
then its repository and branch, each marked by an icon instead of a separator.
A task page has two kinds of tab. The reading tabs (Overview, Debug) keep the
page head (title, lifecycle track, repository and branch, task menu), which
scrolls with the page while the tab bar stays pinned at the sheet's top. The working tabs (Agent, Review, Preview) have no head:
their title row stands in the window's top bar from the moment the tab opens,
and the tab bar is the sheet's first line, so it sits in the same place on all
three and shares a docked side panel's 48px head line. The lifecycle, repository
and branch belong to the record, on the Overview; each working tab states its
live state where it is acted on.
Page tabs are 13/400 words on the bar's baseline, a 1px `--hair` inset line;
the selected one changes only its ink to `--text` and takes that baseline in
`--text`, 1px with square ends, so it covers the hairline rather than sitting on
it. A tab's weight never changes and a tab never carries a count.

### 11.2 Shell invariants

- **The frame is the ground.** The 44px titlebar (Back, Forward, New task) and the
  56px rail share `--ground` with nothing between them, so they read as one
  L-shaped frame. Every page is one sheet inset 8px from the window's right and
  bottom edges, on `--surface` with `--r-md` corners and a `--hair` seam.
- **The rail is permanent and icon-only:** Inbox, Tasks, Chats, Designs, Previews,
  then the update control and Settings at the foot. It never
  expands; names are tooltips. Something waiting on the user is a 7px accent
  dot at the icon's corner, ringed in the ground; how many is in the tooltip
  ("Inbox, 20 waiting") and on the page itself, never a number over the icon. Repositories are managed in Settings; New task opens on the
  repository used last.
- **The window's top bar carries a page title only when the page's own title is
  not on screen**: a task's working tabs, or a reading page scrolled past its
  head. The title row is the title at 13/500 `--text` (48vw at most, the full
  title in its tooltip), then the task's ⋯, then Go to request and any step as
  28px plain buttons.
- **A page with a list** (Chats, Designs) has no head on its sheet: the top bar is its
  head. The list's button, New and Find stand in one run after Forward, and no sign
  moves when the list closes. The name begins where the page begins: beside the open
  list, or after the tools. Then come the repository and ⋯, and the page's own steps
  stand at the end. Where nothing is open, the bar has no name. New task gives way to
  the page's own New.
- **Back stands at one place on every page**, on the line where the page's words begin,
  or after the window's own buttons where they reach further.
  Back and Forward lead through the places that the person saw: a page, a saved view, a
  task, a chat, a Design, a page of Settings. One that is gone is skipped. Cmd+[ and Cmd+]
  do the same.
- Every boundary between two panels is a resize handle: an 8px hit area on the
  boundary's `--hair` seam that draws a 2px `--edge` line on hover and focus, with a
  keyboard-reachable equivalent. A handle on the edge of a
  sheet that clips its overflow lies inside that edge, or nothing can grab it.
- **One scroll owner per workspace**; its head and composer stay put while it
  scrolls. Menus and popovers escape clipping containers and stay inside the
  window. Switching tabs never moves the shell: no new gutter, seam or header
  shift.
- **Degrade by dropping, not by shrinking.** As width goes, the secondary column
  collapses to a toggle and the primary task keeps its size and order. Semantic
  order never changes across widths. Nothing at the app's minimum window
  (1100 × 720) may hide a primary action.
- Content extremes are part of the design: test with a 120-character title, a
  4-digit count, an empty list, and 500 rows.
- **Layer order** is fixed: content → pinned headers → side panel → popover →
  tooltip → modal → toast. A modal's own popovers and tooltips are drawn in the
  modal, above it. Escape closes the topmost only. A popover never survives the scroll of
  the surface it is anchored to.
- Panel widths, collapse state and the active theme persist per user and restore
  on load. Nothing the user arranged is reset by a navigation.

### 11.3 Responsive rules

- **Buttons collapse label-last.** Full label → icon plus label → icon only, in
  that order, and never past icon-only for the primary action on a surface. A
  button that has collapsed keeps its tooltip.
- Toolbars overflow into a trailing "more" menu rather than wrapping. The primary
  action never enters the overflow.
- Segmented controls become a dropdown at the width where their labels would
  wrap (§10).
- Cards reflow by column count, never by shrinking below their minimum: 3 → 2 →
  1, and a one-column card is full width.
- The board is not a card grid: its four phase lanes stay side by side at every
  supported window width, with a 180px lane floor. When a wide rail leaves less
  than that floor, the lanes scroll horizontally; phases never stack inside the
  app's minimum window. A card's status keeps its whole word; in a lane too
  narrow for both, the pull request wraps beneath it rather than clipping either.
- Tables drop the lowest-priority columns first, in a documented order; they do
  not scroll horizontally inside a panel.

---

## 12. Motion

Small and fast. Motion shows continuity, cause or work in progress, never
decoration. Animate `transform` and `opacity`; fills and ink may transition on
hover. Layout never animates: heights and positions change at once, and only
opacity and transform move. Anything entering or
responding eases out. Something already on screen moving to a new place uses
`--ease-in-out`. Never `ease-in`, `ease` or `linear` (the shimmer is the one
linear loop). Leave faster than you arrive. How often a thing happens decides first:
tab switches, disclosures and anything done many times an hour are instant, and so
is everything that a key starts. One rule does that for all surfaces: while the last
input is a key (`data-last-input`), the durations of movement are 0. One exception: a move to
another place in code travels, from a key or a pointer alike, because a jump of
a whole file loses the reader's place. It is one function (`travel.ts`): the
scroller eases from where it is on `--motion-travel` and `--ease-in-out`; a target
more than a viewport away is first jumped to from one viewport short of it, so
every travel is short; a new move takes over mid-flight; wheel, touch, a press
or a key hands the scroller back. A key held down, and reduced motion, arrive at
once. Nothing loops unless work is actually running. A surface that enters also
leaves, faster, through the same mechanism, and a re-trigger takes over from
where it is, so anything that can fire twice is a transition, not a keyframe.
A surface leaves over `--motion-leave`, the way it came, and takes no input
while it leaves. Color and light have their own clock (`--motion-fast`), so what drops
movement keeps them. Durations and curves are tokens.

| Element | From | Duration | Easing token |
|---|---|---|---|
| Hover and state feedback, a field's focus rim | — | `--motion-fast` 120ms | `--ease-out` |
| Button press, a chevron | scale 0.97, a quarter turn | `--motion-small` 120ms | `--ease-out` |
| Tooltip | scale 0.97, after 500ms; instant between neighbours, and as it leaves | `--motion-small` 120ms | `--ease-out` |
| Menu, picker, request sheet | scale 0.97 from the middle of its trigger; at the pointer it is there at once; leaves at 120ms | `--motion-standard` 180ms | `--ease-out` |
| Submenu | opacity only; leaves at once | `--motion-small` 120ms | `--ease-out` |
| Modal | scale 0.97; the scrim (every scrim) fades over `--motion-standard` | `--motion-modal` 220ms | `--ease-out` |
| Floating side panel | 8% from its edge | `--motion-slow` 280ms | `--ease-drawer` |
| Docked side panel | its content fades in; the page makes room at once | `--motion-small` 120ms | `--ease-out` |
| Title row in the top bar, as a reading tab's head scrolls away | 6px up while it fades in; leaves at 120ms; still when a tab opens | `--motion-standard` 180ms | `--ease-out` |
| Disclosure content | nothing: it is there at once, and the chevron turns | — | — |
| The list beside Chats and Designs | the page's sheet slides over it and off it; its words are laid out once and glide to their new middle | `--motion-move` 200ms | `--ease-in-out` |
| Jump to the end of a chat | 4px up; stays mounted | `--motion-small` 120ms | `--ease-out` |
| Toast | 8px up; leaves 4px down at 120ms | `--motion-toast` 240ms | `--ease-out` |
| A pending mark, busy label or placeholder | nothing; it appears at once after the delay and stays at least the hold | `--motion-wait` 300ms delay, `--motion-hold` 500ms | — |
| Something moving on screen, and the working mark as it takes another state | its current position | `--motion-move` (200ms) | `--ease-in-out` |
| Travel to a place in code: a file row, a term, an attention line, a menu choice, J/K, N/P, [ ] | where the scroller is; from one viewport short of a far target | `--motion-travel` 200ms | `--ease-in-out` |
| Expanding or collapsing a surface (a side panel, New task) | its old box, its children held at their size | `--motion-slow` 280ms | `--ease-drawer` |
| A Review file shown full screen, and back | its place in the list | `--motion-move` 200ms | `--ease-in-out` |

**The working mark.** A tile takes about half a second for its way, and less while a
command runs. One mark shows that an agent works (`Mark`): a small
pile of tiles with one free place. Thinking, reading and running are one movement
at three tempos, and writing has a movement of its own. When the person is needed,
or the work is done, the mark stands still. The words beside it name the state and
take the text sweep. The mark sets its clock: the light leaves when a tile lands
beside the words, and it rests while the mark rests. The mark and this light are
the only things that move without an action of the person. The mark uses
`transform` and `opacity` alone, stops while it is out of sight, and has a still
pose for each state under reduced motion, where the words stand in their full ink.
The end of a turn takes the place of the working line, and nothing above it moves.

Nothing animates because a tab or page was opened: a surface that is already
there when its tab mounts (a request bar, the task head, the title row in the top bar) appears still. A hand-built chevron does
not flip when its menu opens; the open fill says so, as on every `Menu`.

A size change is a FLIP transform (`expandMotion.ts`): the surface takes its new
layout at once, its box is drawn from the old box to the new one, and its
children are counter-scaled and pinned to the corner holding the control. Never
animate width or height.

`--ease-out` is `cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out`
`cubic-bezier(0.77, 0, 0.175, 1)`, `--ease-drawer` `cubic-bezier(0.32, 0.72, 0, 1)`.
Under `prefers-reduced-motion` the durations of movement are 0, and fades of color
and opacity stay.

---

## 13. Accessibility

- Visual order, DOM order and tab order agree.
- Focus is always visible (§7.5) and never removed; a modal traps focus and
  returns it to the trigger on close.
- Every icon-only control has an `aria-label`; a tooltip is not a label.
- Colour is never the only carrier of meaning — pair every hue with a word or a
  glyph.
- Contrast floors are solved in the token layer, the same in both modes
  (`docs/design/THEMES.md`): `--text` 7:1; `--muted`, `--placeholder` and status
  ink 4.5:1; `--text-disabled` 3.5:1; control edges, focus rings and `--faint`
  3:1. Using the right token is how a screen meets them.
- Focus is never removed and never conditional on input device for **text
  entry**; the keyboard-only halo is an addition to that, not a replacement.
- Live regions announce state changes that happen without user action (a run
  finishing, a review arriving).
- Honour `prefers-reduced-motion`: transitions collapse, nothing loops.
- Use the established keyboard behavior for each control. Multiline editing and
  input composition must not trigger accidental submission. Escape closes the
  topmost layer. Arrow keys move within a list or segmented control. Every action
  reachable by mouse is reachable by keyboard.
- Preserve normal selection and copying of messages, code, and filenames. Drag
  regions and click handlers must not intercept those interactions.

---

## 14. Details that make it look finished

Check every element you touched against this list.

- [ ] **Centred glyphs.** A fixed-size button centres its icon with
  `display: grid; place-items: center`. The base reset already removes browser
  padding; never add it back. The icon's centre is within 0.5px of the button's,
  and its size lands on whole pixels (a 12px glyph in a 16px mark, 16 in 28, 13
  in 24).
- [ ] **Radius follows height.** A 16px mark takes `--r-2xs`; 20 to 24px takes
  `--r-xs`; 28 to 36px takes `--r-sm`; a container 40px or taller that never
  collapses takes `--r-md`. A collapsible thing takes the radius of its collapsed
  height. Nested: the outer radius minus the inset (§9).
- [ ] **One edge per boundary.** A container draws its edge and children never
  redraw it. When children paint an opaque ground to the edge, the edge is a
  `border` with `overflow: clip`. Two lines within 14px means one is wrong.
- [ ] **Whole-pixel line boxes.** Single-line text sits on `--lh-meta`,
  `--lh-ui` or `--lh-body`. A control's height comes from its height token with
  `align-items: center`, never from padding plus line-height.
- [ ] **Nothing inherited by accident.** No 16px text, no browser bold, no
  generic monospace, no native button padding, no native select arrow, no blue
  link, no browser focus outline.
- [ ] **Mono only for strings the user copies**: paths, hashes, branches,
  commands, payloads. Never durations, counts, status words or prose.
- [ ] **Tabular figures** on every count, time, line number and value that
  updates.
- [ ] **Every state drawn.** Hover is one fill step; press is `--press`, or scale
  0.97 on a button; keyboard focus adds the halo to the resting rim; disabled is
  a fill and an ink. A pointer click on a button shows nothing.
- [ ] **Truncation.** One line, an ellipsis, the full value in a tooltip; a
  machine value never wraps mid-token.
- [ ] **Alignment.** Text in adjacent rows starts on one column; an icon sits
  6px from a button's label and 8px from row text, optically centred.
- [ ] **No content shift** when hovering, toggling, loading or counting (§6.3).
- [ ] **Empty, loading, error, stale and longest-content states** rendered and
  looked at, not assumed.
- [ ] **Both modes.** Nothing relies only on a shadow, which is invisible in
  dark, or only on a fill step, which is weak in light.

---

## 15. Quality gate

A UI change is done when every line below is true and the PR says how each one
was checked.

1. **Real app, real data.** Run the desktop app from this branch with a fresh
   profile (`--user-data-dir=<scratch dir>`, never your own profile)
   on a disposable testing repository, with real tasks and real agent runs. Use
   the dev seed only for a state a real run cannot reach, and name it.
2. **Every state you touched, reached for real**: rest, hover, press, keyboard
   focus, disabled with its reason, pending, empty, error, stale, and the longest
   real content (a 120-character title, a four-digit count, 500 rows).
3. **Both modes**, in Graphite and in one warm theme.
4. **Two windows**: the minimum, 1100 × 720 (880 × 576 CSS px at the default
   zoom), and a wide one, each with and without a docked side panel.
5. **At the smallest default zoom, 125%, beside the closest shipped surface.** If the
   new one reads bigger, heavier, busier or wordier, fix it.
6. **Measured.** Read the computed height, font size, family, weight,
   line-height, radius and icon box of each new element and compare them with
   §3 and §9. Run `tools/design-audit.js` on the screen (see its header) and
   clear what it lists.
7. **Keyboard.** Tab order follows the visual order; the halo appears only from
   the keyboard; Escape closes the topmost layer; every action works without a
   mouse.
8. **Motion.** Tab switches and keyboard actions are instant, nothing animates
   on mount, and reduced motion makes every change instant.
9. **Words.** Read every string you added and delete any that an icon, a state
   or a tooltip already carries (§5).
10. **Independent review.** Someone who did not build it reviews the
    screenshots with the brief below. Fix what they find and re-run the gate on
    what changed.
11. `npm run check:themes`, `npm run typecheck` and the affected tests pass.

Report what ran, what was seeded or simulated, and what was not verified.

**Reviewer brief**

> You did not build this. Open each screenshot at 100% beside the closest shipped
> screen. List every element that: is larger or heavier than its neighbours; has
> words an icon, a state or a tooltip already carries; states a fact twice; moves
> when something near it changes; uses a middle dot, a bullet or an em-dash in
> copy; has a radius too round for its height, a doubled edge or a missing edge;
> sits far from what it changes; or would look out of place in Linear, Claude,
> Codex or Cursor. Cite the DESIGN.md section for each.

---

## 16. Adding something new

§1 covers every change. Before adding a new component, token, hue or surface,
also answer all five:

1. Does an existing pattern cover this with a prop? (If yes, use it.)
2. What does the user learn or do that they couldn't before?
3. Which token roles does it use — and does it need a new one? A new token must
   derive from the six seeds (`docs/design/THEMES.md`) and be added to every mode.
4. What are its rest, hover, active, focus, disabled, loading, empty, error and
   overflow states?
5. How does it behave at the minimum width, with the longest realistic content,
   and under reduced motion?

If any answer is "unclear", the design isn't finished. Ship the existing pattern
and raise the gap.

---

## Appendix A — element → token map

The binding reference. Every element in the app appears here; if a surface you
are building is not listed, use the row for the closest structural equivalent —
do not choose a colour. Blank means the property is not set at all (which is the
correct answer far more often than a border is).

### A.1 Shell

| Element | Background | Text | Border / divider | Shadow |
|---|---|---|---|---|
| Window / app root, titlebar | `--ground` | `--text` | — | — |
| Rail | `--ground` | — | — | — |
| Rail item, rest | — | `--muted` | — | — |
| Rail item, hover | `--hover` | `--text` | — | — |
| Rail item, selected | `--sel` | `--text` | — | — |
| Rail dot, waiting on you or an update | `--accent` | — | 2px ring in the item's fill | — |
| Content sheet | `--surface` | `--text` | `--hair` seam (outset) | — |
| Rail inside a sheet (Review index, Settings sections) | `--panel` or none | `--text-soft` | `--hair` on the attached edge | — |
| Panel header / toolbar | inherits parent | `--text` | `--hair` below | — |
| Panel boundary, structural | — | — | `--hair` seam | — |
| Resize handle, hover | `--edge` | — | — | — |
| Scrollbar thumb | `--edge` | — | — | — |

### A.2 Type roles

| Element | Token |
|---|---|
| Page title, section heading, card title | `--text` |
| Body prose, secondary sentence | `--text-soft` |
| Helper text, metadata, timestamps, counts, group labels | `--muted` |
| Placeholders | `--placeholder` (the `--muted` floor) |
| Inactive counts, disabled meta | `--faint` |
| Link, rest | `--accent-ink` |
| Link, hover | `--accent` |
| Machine values (paths, hashes, branches) | `--muted`, or `--faint` when secondary |
| Code: plain identifiers and punctuation | `--text` |
| Code: keywords; attributes and keys | `--syn-keyword`; `--syn-attribute` |
| Code: strings; numbers and constants | `--syn-string`; `--syn-number` |
| Code: functions; types; markup tags | `--syn-function`; `--syn-type`; `--syn-tag` |
| Code: comments (upright) | `--syn-comment` |
| Text on a primary button | `--on-primary` |
| Error message under a field | `--blocked-ink` |
| Text selection highlight | `--sel` |

### A.3 Containers

| Element | Background | Border | Shadow |
|---|---|---|---|
| Card, plan card, decision, request | `--card`, `--light-card` | — | `--shadow-card` |
| Card, hover (clickable) | `--card-hover` | — | `--shadow-card` (unchanged: hover is a fill step) |
| Card internal divider | — | `--hair` | — |
| Framed list (settings, a table, the Inbox) | `--card`, `--light-card` | — | `--shadow-card` |
| Settings row separator | — | `--hair` | — |
| Menu, popover, dropdown, context menu | `--overlay`, `--light-card` | — | `--shadow-pop` |
| Menu item, pointed | `--sel` | — | — |
| Menu item, chosen | — (a check) | — | — |
| Menu separator | — | `--hair` | — |
| Modal | `--surface` in dark mode, `--card` in light mode | — | `--shadow-modal` |
| Modal scrim | `--scrim` | — | — |
| Now panel | `--card`, `--light-card` | — | `--shadow-card` |
| Overview record group (Details, preview, History, agent review, PR) | `--panel` | — | — |
| Section label | — | — | — (text `--muted`, `--t-help`/500) |
| Side panel, docked | `--surface` (its own sheet) | `--hair` seam | — |
| Side panel, floating | `--surface` | — | `--shadow-pop` |
| Tooltip, toast | `--overlay` | — | `--shadow-pop` |
| Table / comparable list, settings group | `--card`, `--light-card` | `--hair` between rows | `--shadow-card` |
| Review thread (finding, discussion, the person's comment, the line composer) | `--card`, a band across the file | `--hair` seams where it meets code; the thread jumped to, or in focus: a 2px `--focus-ring` line down its left edge | — |
| Review finding, earlier review | `--panel` band | `--hair` seams | — |
| Folded thread, dismissed finding | `--panel`, a 28px row like a gap | `--hair` seams | — |
| Suggested change in a comment | `--well`, its lines in the diff's tints | — | — |
| Code / payload block | `--well` | — | — |
| Message field of a chat | `--card`, `--light-card` | focused: `--field-edge-focus` | `--shadow-card` |
| The person's message | `--bubble` | — | — |
| Empty state container | — | — | — |

### A.4 Controls

| Element | Background | Text / glyph | Ring |
|---|---|---|---|
| Primary button, rest | `--primary` | `--on-primary` | — |
| Primary button, hover | `--primary-hover` | `--on-primary` | — |
| Secondary button, rest | `--control` | `--text` | `--shadow-control` |
| Secondary button, hover | `--control-hover` | `--text` | `--shadow-control` |
| Ghost / icon button, rest | — | `--muted` | — |
| Ghost / icon button, hover | `--hover` | `--text` | — |
| Destructive button, rest | `--blocked-bg` | `--blocked-ink` | — |
| Destructive button, hover | `--blocked-bg-hover` | `--blocked-ink` | — |
| Destructive menu item, rest and highlighted | the menu's own (none, then `--sel`) | `--blocked-ink` | a hairline separator above it |
| Primary button, active | `--primary-press` | `--on-primary` | — |
| Any other button, active | `--press` over its rest fill | unchanged | — |
| Any button, focus (pointer) | unchanged | unchanged | — |
| Any button, focus-visible | unchanged | unchanged | `--focus-ring` 3px |
| Primary button, disabled | `--primary-disabled` | `--text-disabled` | — |
| Any other button, disabled | `--field-disabled` | `--text-disabled` | — |
| Input / textarea, rest | `--field` | `--text` | `--field-edge`, clear at rest |
| Input, hover (single-line only) | `--field-hover` | `--text` | — |
| Input, focus (any) | `--field-focus` | `--text` | `--field-edge-focus` inset 1px (neutral) |
| Input, focus-visible | `--field-focus` | `--text` | + `--focus-ring` 3px |
| Input, error | `--field` | `--text` | `--blocked` inset 1px |
| Input, disabled | `--field-disabled` | `--text-disabled` | as at rest |
| Placeholder | — | `--placeholder` | — |
| Composer in a form | `--field` | `--text` | as an input, no hover |
| Composer hint / affordance row | — | `--muted` | — |
| Segmented track | `--field`, `--r-sm` | — | — |
| Segmented item, inactive | — | `--muted` | — |
| Segmented item, active | `--control`, `--r-xs` | `--text` (weight unchanged) | `--shadow-control` |
| Select in a form | as an input, open as focus | `--text`, chevron `--muted` | as an input |
| Select in a settings row | `--control`, hover and open `--control-hover` | `--text`, chevron `--muted` | `--shadow-control` |
| Checkbox, unchecked | `--control` | — | `--control-edge` inset 1px |
| Checkbox, checked | `--accent` | `--on-primary` | — |
| Radio, 14 square | none | — | `--control-edge` inset 1.25px; chosen, `--text` inset 4px |
| Toggle track, off | `--control-edge` | — | — |
| Toggle track, on | `--control-on`, the accent where the knob is clear on it | — | — |
| Toggle track, disabled | `--press` | — | — |
| Toggle knob, off and on | `--control-knob` | — | `--shadow-control` |
| Toggle knob, disabled | `--text-disabled` | — | — |
| Slider track / fill / knob | `--field` / `--accent` / `--card` | — | — |
| Search field | `--field` | `--text`, icon `--faint` | as input |
| Filter chip, rest / active | `--field` / `--sel` | `--muted` / `--text` | — |
| Tab, inactive / active | — | `--muted` / `--text` (400 both), active underline 1px `--text` over the 1px `--hair` baseline | — |
| Keyboard hint (⌘↵) | `--field` | `--faint` | — |

### A.5 Rows and tables

| Element | Background | Text |
|---|---|---|
| Row, rest | — | `--text` |
| Row, hover | `--hover` | `--text` |
| Row, selected | `--sel` | `--text` |
| Row, pressed | `--press` | `--text` |
| Row, disabled | — | `--text-disabled` |
| Row secondary line | — | `--muted` |
| Row separator | `--hair` | — |
| Table header | — | `--muted` |
| Table header separator | `--hair` | — |
| Zebra striping | never | — |

### A.6 Status, progress and data

A status pill is a `-bg` fill with the matching `-ink` text. A status dot or bar
**standing alone** uses the base hue. Never the reverse. A glyph *inside* a pill
inherits the pill's ink — the pill already carries the tone, and a second tone
inside it reads as a second fact.

| Element | Fill | Ink |
|---|---|---|
| Working, running pill / dot | `--accent-soft` / `--accent` | `--accent-ink` |
| Waiting pill / dot | `--waiting-bg` / `--waiting` | `--waiting-ink` |
| Blocked, error pill / dot | `--blocked-bg` / `--blocked` | `--blocked-ink` |
| Verified, merged pill / dot | `--verified-bg` / `--verified` | `--verified-ink` |
| Idle, draft pill / dot | `--idle-bg` / `--idle` | `--muted` |
| Neutral count badge | `--field` | `--muted` |
| Progress track / fill | `--field` / `--accent` | — |
| Progress step, done / active / pending | `--verified` / `--accent` / `--idle` | `--muted` label |
| Lifecycle stage, done / current / upcoming | — | `--muted` / `--text` 500 / `--faint`; current glyph per status |
| Task state badge (card) | the tone's `-bg` (`--accent-soft` while running) | the tone's `-ink` |
| Inbox reason and tile | tile: the tone's `-bg` | `--waiting-ink` / `--blocked-ink`; neutral reasons `--muted` |
| Plan step, done / current / pending | — | label `--muted` / `--text` 500 / `--text-soft`; mark `--muted` / `--text` / `--faint` (check / dot / ring) |
| History row | — | title `--text`, source `--text-soft`, time `--muted`; no mark |
| Stale ribbon | `--waiting-bg` | `--waiting-ink` |
| Skeleton / loading placeholder | `--field` | — |
| Diff added / removed | `--diff-added-bg` / `--diff-removed-bg` (clear versions of `--verified` / `--blocked`) | number and marker `--verified-ink` / `--blocked-ink`; code in its syntax inks (A.2) |
| Accent-tinted surface (selected filter, active pill, `@`-mention chip) | `--accent-soft` | `--accent-ink` |
| Categorical dot / bar (repo, agent, saved view) | `--id-1` … `--id-6` (§7.7) | label stays `--text` / `--muted` |
| Avatar fallback (initials; a person glyph when the account is unknown) | `--field` | `--muted` |
| Focus rim, text entry | — | `--field-edge-focus` inset 1px (neutral) |
| Focus halo, keyboard only | — | `--focus-ring` 3px |

`--id-*` are derived from the `skill` seed by the rotation in `docs/design/THEMES.md`, carry no
semantics, and are never used for text — never reuse a status hue for a category,
or an `--id-*` for a state.

---

## Appendix B — Surface specs

What was decided for specific screens. Every rule above still applies; these
record the screen-level choices so the next change starts from them.

**Task collection cards — fixed content order.** The top line holds the
repository in `--muted` sans on the left, only when the view spans repositories,
and the state badge on the right, only when it refines the lane (a Ready task
in Backlog / Ready has none); then the title at `--t-body`/500, with the actions
menu revealed on hover beside it; then, when there is one, a fork's lineage or
the In review view's finding count as one quiet line; then the pull request:
GitHub's icon for its state and its number, plus delivery progress only when the
badge does not already say it, so "Checks failed" never sits beside "checks
failing". No rule inside the card, no card inside a card. The whole card
carries the hover fill and there is no separate "Open" link.

**Inbox rows.** The Inbox is one list on a raised card. Each row leads
with a 28px tile: the glyph for the kind of decision (approval, question, retry,
failure, checkout, Git, review, delivery, finish) on a tint of its tone; then the title
with what it needs beneath it — the reason in its tone ink, then one recorded
fact, the agent's question or the command; the repository when it
distinguishes; the age; and, for a plain command approval only, its decisions
in place. The whole row opens the task; there is no "Open task" button. A
finished review waits on the person in one of four words, as the board card
says it too: Agent asked a question (an answer to a request needs their
decision), Review failed, Fixes ready for review (the agent answered a request
and the code changed), Needs changes. A review that finishes also says so in a
toast, wherever the person is, but not on the Overview and the Review tab of its
task, which show the result.

**Agents.** Settings › Agents follows Repositories. Its head keeps Recheck,
a sign, which reads the runtimes again and checks every connection.
- **One row per agent** in one settings list: its
  `Mark`, its name, its state in a few words, one row open at a time.
  The open row holds the ways the adapter declares as a segmented control, the
  chosen way's line and its step; the switch and Options sit at its foot.
- **Models** keeps the five role defaults, each on its agent's active source.
  A role whose agent is off keeps it and says "{agent} is off" in the blocked
  ink under its name (`roleReadiness`); nothing falls back, and its work is
  held with that reason. New task opens on Implementation's agent even while
  it is off; Create is held with that reason only while an agent that is off
  is chosen, and the picker shows that agent's models unavailable with it.
- **The picker** groups by agent, "Codex" and "Claude", each group titled by
  the agent's name alone, offering its active source's models. The agents whose
  source is not connected share one last row, "Connect Claude" for one or
  "Connect an agent" for several, which opens the agents of Settings › Agents
  in a dialog over the page, that agent's row open. What a source bills is never said in the picker. A
  choice names no connection. In a composer the model chip is the model's
  name. With no model chosen, the chip names the agent. Where the form says why the agent or its source cannot run, the
  chip is not marked red too (6.6).
- **Whom a turn billed** is said where the account is chosen, in Settings ›
  Agents. New task with nothing to run says "Connect an AI account to start."
  where Create task waits, and its primary is Connect an agent. A task whose
  agent is signed out or missing offers that step, such as Connect Codex, in
  place of Retry and Continue, which come back once the agent can run.

**This computer while its engine is not ready.** Only this computer's
parts say so, in place, under their own heads: its tasks' pages (with the
task's title), Designs, Previews, its Settings sections and the
lists. The frame, the rail and New task's place stay usable. The words name
this computer, never its engine.

- **Starting** is a first read like any other: each page stands in its own
  layout and its reads wait for the engine. On the very first start nothing is
  known, not even which page comes, so the sheet stays empty until it is.
- **Restarting** is one still, muted line where the content goes,
  "Restarting…", shown only after the pending delay.
- **Stopped** is one title in the state's words ("Task Monki could not start
  on this computer", "Task Monki keeps stopping on this computer", "Another
  Task Monki is using this computer's data", "Another version of Task Monki
  saved this computer's data", "Task Monki could not read this computer's data"), at most
  one fact, the one step that helps, and the output behind Details. The step
  is Restart; Check for updates, then the update's own steps as the rail's
  notice says them, for data another version saved; Show data folder, an outline
  step, for data it cannot read. Quitting is the system's. Nothing takes the
  focus.
- **New task waits in its place** while nothing can take a task: while this
  computer starts, restarts or has stopped, and on setup. It is
  `aria-disabled`, its reason in the shared tooltip: the state's own words or
  "Setup is not finished".

**First-launch setup.** One column of Settings' rows on its reading column,
under "Set up Task Monki" with no line beneath: "This computer", with Recheck
at the end of its line, holds Repository (its folder
in mono, or "No repository", and Choose folder), Agent (its name and version,
or why it cannot start in the blocked ink with Go to Agents) and Git; then the
foot, Finish setup alone, which only Git holds, described by its row. A folder that
could not be added says why in a notice under its row, and Choose folder takes
the focus back. GitHub's and GitLab's links are Settings' alone. A tool reads
its version, "Not found" or "Could not run", here and in Settings › Tools.

**The Now panel.** A single sheet that asks the user for a step has exactly one
raised element: the Now panel, at the top of the work column. It holds the step
the subject needs now, and its owner follows the UI priority in
`docs/PRODUCT_WORKFLOW.md` — a pending request, the checkout, recovery,
running work, an unmerged pull request, finishing, setup, or how a closed
subject ended.
Each owner brings the controls it already has; the panel only decides which one
leads, so the next step never moves between cards. When the board card's word
for the task is the agent review asking for action, finishing holds the panel
even while a pull request is open: the next step is the review's. A review asks
for action only while a finding is open; once the user dismisses the last one,
the pull request leads again. Its anatomy
is fixed: a factual title, at most one fact or one line of quoted provider
text, then the actions. The title and its facts read as one group, 8px apart; the
panel's other parts stand 12px apart inside its 16px inset. A fact is set the
same way whichever owner states it, in its tone's ink only while the step is
the person's to take. The title is the board card's word for the task, unless that
would only repeat the lifecycle stage. An owner with something more specific to
say keeps its own words: "Codex wants to run a command", "Codex is working".
While no pull request exists and finishing holds the panel, opening one is a
finishing action here; otherwise PR Status offers it as a section, so it appears
exactly once on the page. Marking done despite open evidence is the owner's
override: never the filled primary, always under the More menu with its
disabled reason inline. At most three actions sit side by side; past three, the
first two stay and the rest move under More.

An open pull request's step is one blocker and its way through, in this order:
evidence read for an earlier head or before a push was refused (Refresh), a
worktree out of step with it (Sync branch, Push update, Pull changes; fixes the
agent made and nobody pushed lead as Changes not pushed), a base that moved
(Update with main), failed checks (Fix checks, and Re-run failed for checks the
repository's own runs or jobs produced), comments to address or answers to post
(Address comments, Reply on GitHub), then Mark as ready and Merge. A pull
request closed without merge offers Create draft PR while its branch can open
another, then Archive task. Where the person pushes the branch themselves, the
card before a pull request shows the command in a well with Copy, and Connect
takes Create draft PR's place while the host is not connected. The title, the
fact and the lead action name the same blocker, and the board and the Inbox name it in the same order. The fact
line names the blocker and why its action leads: who asked for changes and how
many threads are open, what is not pushed, the base it is behind. Failed checks
are listed instead, three at most and then how many more failed; each row is its
own disclosure (the mark, the name, a chevron, how long it ran), with an icon
link to the check's page beside it. An open row shows the end of its log in a
well under it: 15 lines, long ones wrapped, that scroll and open at the
end; reading holds that height. Address comments lists what it sends, one row
per comment (its author, its place and its first line), and a row opens that
thread in Review.
The step follows whose turn it is: once the person wrote the latest comment, or
asked again every reviewer who requested changes, the pull request waits on its
reviewers (Waiting for review, "Waiting on alice"), the step offers nothing and
the Inbox and board raise nothing, until a reviewer answers. While an agent
turn runs, delivery raises nothing either. Writes to the platform are the
person's: Mark as ready is one
click; Merge and Reply open a dialog that shows what goes out (the method the
repository allows, the branch to delete, each reply as an editable text with
its Resolve thread choice) before anything is sent. When another step holds the
Now panel, such as an agent review asking for action, the same actions sit in a
quiet Delivery section below it, as Finishing does, with the pull request's word
and fact as its facts; the section is left out while every action is paused.

**The pull request record.** First in the record column while a task has a pull
request: the platform's state icon, the number in `--muted` and the title at
`--t-body`/500 (two lines at most, a link to the platform), the branch and its
base in mono `--t-help`, then one `Fact` per gate — Checks, Reviews (a
line per reviewer: the state follows the name,
muted unless it has a tone, and wraps beneath it whole when the pair does not
fit; on a person who answered and is not asked yet, an icon to ask them to
review again; a bot is never asked), Threads (a link to the Review tab while
any is open), Merge (left out while another gate states what holds it). A
gate's word takes its tone's ink, and nothing else in the group does: failed
is blocked, checks in flight are working, and canceled or skipped ask
nothing. A head whose checks are not listed yet reads Not reported yet. The
Checks summary opens into 28px rows under its own row: the mark, the name, its
state in neutral words, the time it ran, and an icon link to the platform. The
refresh control and "Updated" time sit in the group's head. The group holds no
action. The groups of Debug are the same parts: a `Group` for each source, its
entries as `Row`s with the time at the end, and names with values as `Facts`.

Provider text is quoted, never set as Task Monki's own: under a title or caption
that names the agent, with a 2px `--edge-raised` rule along its left edge.

Everything else on the page is a section: a quiet label (`--t-help`/500,
`--muted`), then content. Space separates sections; no rule runs under a label.
The story's sections (request, result) are flat: no card, no fill. Record
content — the pull request, Details, the preview, History, and the agent review
in the story — is a `Group`: the quiet ground `--reference`, a 16px
inset, no edge or shadow. It reads as reference and what is raised as "act", so
the groups never compete with the Now panel. Record groups sit 8px apart. The panel's primary is the page's primary; actions in a
section stay secondary. A disabled action keeps its place, and its reason is
stated once beside the actions and tied with `aria-describedby` (a disabled
button cannot take focus, so a tooltip alone never reaches the keyboard).

**A task page reads in lifecycle order.** The work column is the story: the Now
panel, the request (omitted when it only repeats the title; a long one opens
in place from "Show more" under its text, and an issue's or pull
request's own text is quoted under its author), the result (what the agent
reported, attributed, above the files Task Monki captured, or "No file changes"
when the run left the worktree as it found it), and the agent review once one
exists. A fixed
300px record column beside it holds the pull request once one exists, then Details (one label and value per row; a
setting's companion, such as the model's effort, stands under it in muted ink), the preview, and History: the date
once per day, then what happened with its time on the right and who recorded it
beneath, with each entry's evidence left to the full ledger in Debug; Full history
shows every entry in place. An empty section is never
rendered: the Now panel offers what has not happened yet.

**The Review tab.** The change is read in two modes: the Guide, the review's
walkthrough of the change intent by intent (below), and the Diff, the complete
change in the order that matters, with the reviewer's findings, what people said
on the pull request, and the person's own comments on the code they are about.
Both read the code in the same file units, rows, gaps and bands.
Like every working tab, Review has no page head: the title row sits in the
window's top bar and the code gets the room. Nothing on the tab explains itself in words a
control's icon, state or tooltip already carries.

- *Toolbar* (40px). The mode control (Guide, Diff; G switches) leads; then the
  review's state on its ground, as in every bar, and its time (Needs changes in the waiting tone,
  as everywhere, and Review failed in the failed one; No agent review, not Not reviewed, once people
  reviewed the pull request; Fixing review feedback while the agent takes a
  turn after the review; the agent's request, such as "Codex asked a question",
  with Go to request while it waits on the person; a turn that stopped, such as
  "Connection lost", with Go to agent); then Compare, the menu of what the
  Diff shows: All changes; the round, Since the review once an out-of-date
  review has changes since it, which it then leads with, or Since the last review
  once a re-review is current (each exactly what changed from the code that
  review read, kept when it started, so an out-of-date review's findings sit on
  the lines it read, on the old side); then the branch's history in order, after
  a `--hair`: All commits while work beside them is uncommitted, each commit by
  its number, subject and age, and Uncommitted. It never offers an empty scope,
  or one that shows what another does: one commit alone is the whole change.
  While a commit is read, Previous and Next commit sit after the menu, so they
  never move as its subject changes. Then a View icon (By importance, By path;
  expand or collapse every file); all of these in the Diff alone; and the review
  action, a step with a ground beside the state it changes. A stale review keeps Run review again as the primary
  there, in both modes, until a request is written, whose sending in the foot
  then leads; a finished, current one offers it as an icon beside its time.
  When the Guide has no walkthrough to show, its step sits where the
  walkthrough would be instead, the primary only where the foot offers none.
- *Navigator* (a wide `SideList`: 264, and 224 in a narrow page, in the Diff). Its switch (Files, with viewed
  progress as "2/7", and Feedback) sits at its top. Files: the shared file
  filter (every word typed is in the path, in any case; Enter goes to the first
  file it keeps, Escape clears it and then gives the keys back; / finds it),
  then the files by importance: files with an open
  Blocker or Major, then code with each test right after the code it covers,
  then styles and markup, configuration, documentation, and generated files,
  collapsed. One `Row` each: the file's mark, the name in mono, its folder
  muted, a comment count when it has feedback, then the counts or the viewed
  check; "No files match" when the filter keeps none. The file
  being read, followed as the person scrolls and set by every move, sits on
  `--sel`, as the chosen row of every list. Feedback
  lists every finding and comment by what happens to it, each group's label
  with its count: To send, Suggestions, On GitHub (the pull request's
  discussions not added: unsent ones that still ask for something, then sent
  ones, then remarks), or for an out-of-date review From the earlier review;
  then what is settled (dismissed or accepted findings, those a re-review
  resolved, threads resolved on GitHub) as one last group, Settled, folded until
  opened. Each row has two lines: what was said, then who said it (a finding's severity, blocker and major in `--blocked-ink`), its state, and its
  place as the file and line (the whole path in its title). On GitLab the words are GitLab's. When the
  platform has more discussions than were read, More on GitHub ends its group.
- *Brief.* Facts before opinions: the request, what the agent reported (quoted),
  then the review's summary. After the agent answers a request, its answer to
  each item spans the brief under them (Fixed, Not changed, Needs your decision,
  or No answer, then its note; Accepted once the person accepts it; the location
  goes to the finding or file), with Reply when an item waits on the person,
  until the next review reads them. Open
  on the first visit to a review run and again when new answers arrive; folded,
  it is the request's first line. While the Diff reads a commit, the commit's
  own brief stands in its place (*Commits*).
- *Files.* Each file is a 1px `--edge-raised` border (`--r-sm`; it collapses to
  its 36px head) with a sticky head at table-row scale and no edge of its own,
  only a `--hair` seam under it while open: the chevron, the file's mark and
  its path as one toggle (⌥: every file), the directory muted before the name,
  "from" and the old path for a rename,
  "Invisible characters" in `--waiting-ink` when an added line holds a
  character no reader sees that changes how code reads (a direction control,
  a zero-width space, a byte-order mark past the file's start; never the
  joiners emoji need), the open findings in words, the counts, the shared
  checkbox for viewed (no label; none on a commit), ⋯ (Comment on file, Show whole file, Ask about
  this file, then where it opens), then Full
  screen: the file takes the whole page, its head the sheet's 48px first line,
  while the tab bar, toolbar, navigator, brief and foot step aside; J/K and N/P
  move it to the next file or finding, and Escape or the same control returns. A viewed or generated
  file collapses, but its open findings stay as one-line rows: Viewed never
  hides a finding.
- *Rows.* The gutter is the line number (the old side's on a removed line),
  one width for the whole review so the comment "+" (16px, `--r-2xs`, its
  glyph centered) fits beside the largest number and code starts on one column;
  while the checkout can fill files it holds four digits, so revealed lines never
  widen it. The "+"
  shows on the row under the pointer and fills when the pointer is on the
  number. Pressing a number, or dragging across several, opens one comment for
  that line or range, and Shift on another number widens it; its lines keep
  `--sel` and accent ink in the gutter on every kind of line while it is
  written. Then the marker and code that wraps, in its syntax colour (§7.9);
  the gutter takes the row's tint.
- *Threads.* What is said about the code is part of the file, not a card on
  it: under the last line of its range, a band across the file on `--card`
  with a `--hair` seam where it meets code (bands in a row share one), no ring,
  radius or shadow. Its words keep one reading column from the code column,
  720px at most, and each author's mark (the `Avatar`) hangs in the gutter beside their name, so a comment and the code it is about start on one
  column. A band says the lines it is about only where its place does not:
  under its row only a range ("Lines 3–5"), at its file's top any line ("Line
  19"; the person's own on the old side are "Removed", the platform's "Old"),
  in muted 12px on its head after the author and age, or after a finding's
  title; above the files, its file and lines in mono under its head. A head
  reads as its facts first (who, when, which lines, its state) and its
  controls last, at the right end. Every
  comment's words read the same, the person's own and other people's: rendered
  markdown in `--text-soft`, cut after twelve lines until Show more. Nothing inside a
  band is a box of its own: a suggested change is a `--well` with the diff's
  tints on its lines, the label above it; folded, a thread is a 28px row on
  `--panel` like a gap, who or what it is first in `--muted`, its line cut short
  with all of it in its tooltip, and its way back (Restore, Reopen) at the end.
  A control that goes away when pressed, folding or opening its band, leaves
  the keys on the band. Feedback without a place in the files sits above them,
  framed as a file is.
- *Gaps.* The unchanged lines between hunks are one 28px row on `--panel`: the
  count in words at the code column ("19 unchanged lines") and the enclosing
  symbol in mono `--faint`. When the checkout still holds the captured file
  (its blob is the capture's new side and every hunk line reads the same), the
  row is the control: its label opens every hidden line, and a gap longer than
  20 lines also opens 20 at a time from two fixed 24px steps in its gutter, up
  from the change below and down from the change above (the file's first gap
  opens only up, its last only down). The lines after the last hunk have a gap
  row too. Revealed lines are ordinary context rows; the gap shrinks or goes,
  the height changes at once, and nothing above the gap moves. The file's ⋯
  shows the whole file and goes back with "Show changes only". When the checkout
  no longer matches, the gaps stay words and that item is disabled with
  "Differs from the checkout". An earlier capture never opens its gaps. The
  review holds only changed files; any other file opens in the editor from ⋯.
- *Findings.* A thread band with no mark in the gutter (the severity says it is
  the review's), its severity as a word (blocker and major in
  `--blocked-ink`), in a re-review "Still open" or "New" beside it, its lines
  after the title where its place does not say them and the agent's answer
  once there is one, then its actions at the end of the title line: Add to
  request on a Minor or Nit (Blocker and Major are in by default), Ask (opens a
  side chat about this finding), and Dismiss, a menu of
  reasons (Incorrect, Intentional, Won't fix now, With a note…). The next review
  never raises an Incorrect finding again, raises an Intentional one only when
  the code around it changed, and leaves a deferred one alone. A dismissed
  finding folds to one line with its reason and Restore.
- *Pull request discussions* are other people's words in the same band as a
  finding: the author at 500 beside their mark, a review's verdict and the
  comment's age muted, its lines where its place does not say them and its
  state (Resolved, Replied once the person wrote last, Sent, the agent's
  answer, or Outdated), then at the end of the head Add to request, Ask
  (opens a side chat about this discussion), a check that resolves the
  thread (pressed, in `--verified-ink`, once resolved, and pressing it reopens
  it), and Open on GitHub. Each comment sits under its author, replies under a
  `--hair` from the code column, and HTML the platform renders reads as its
  words; past three replies, all but the latest fold
  behind a count, and replies the platform has beyond those read say so with a
  link. A suggested change reads as a diff: the lines it replaces, when the
  diff shows the thread's own lines, then the lines it suggests. The last row of
  an open thread is the reply row: the person's mark and a 28px Reply field
  that grows into the composer when they write, with Resolve thread and
  Cancel and Reply under it (⌘↵ posts, Escape leaves it). R puts the caret
  there. Once the agent answered the thread, its note is quoted above the reply
  row for the person alone, and the reply starts from the one fact Task Monki
  observed, "Changed in <hash>.", only when the answer is Fixed and the
  thread's file changed since the review; otherwise it starts empty. Resolve
  thread starts unchecked: resolving is the person's call. Nothing posts until the
  person posts it, and posting keeps the place in the diff. Once the pull
  request is merged or closed, none asks for anything and none can be answered
  here. A thread
  sits under the last line of its range while the diff shown is the head the
  platform read it on; otherwise, or once its lines changed, it sits at its
  file's top, and one about the whole change sits above the
  files. A resolved thread, or a remark that asks for nothing, folds to one line
  that opens it. None goes to the agent unless added; N and P step through open
  discussions after the findings.
- *Comments* are the person's own, in the same band: their mark and You, and
  Edit and Delete as signs on the head. They can be written any time the current diff is shown and are saved
  with the task as written. One is written at a time, and its composer is the
  comment it becomes: the same head, the field on the code column, then Ask at
  its left (it hands the lines and the text to a side chat instead of the request),
  Cancel and Comment; Edit turns the words into the field in place. Choosing
  other lines moves it with its words. ⌘↵ saves, and the saved comment takes
  the keys; Escape closes it when nothing typed would be lost, and otherwise
  leaves it open with its words, where C returns; Cancel discards. Delete
  folds a comment to a line with Restore, which brings it back where it was
  until the request goes or the tab closes.
- *Answers.* Once the agent answered the person's latest request after the
  review, each answered item's own band, a finding, a thread or a comment, says
  the answer: its outcome under the agent's mark among the head's facts
  (Fixed, Not changed, Needs your decision), its note quoted under the agent's
  name and time, then Accept answer and Add to request. The agent's word never
  settles an item, even Fixed; accepting does, and folds a finding or a
  comment to one line with Accepted and Reopen. The items sit on the lines of
  the code the review read: in what changed since the review, on the old side,
  as the review's findings do. Add to request opens a comment that starts from
  a quote of the item, on the row its band sits under as the diff shown
  numbers it, or on its file when that row takes no comment (a removed line in
  what changed since the review).
- *Foot.* Always present: the message field to the agent, and in its tools what
  is queued ("1 fix, 2 GitHub comments, 1 comment"), which opens the request
  sheet, and one primary: Request changes when something is queued
  (Address comments when what is queued is only the pull request's comments),
  otherwise the step that finishes the task, which waits as a secondary while
  an out-of-date review's Run review again leads. With nothing queued the
  field and that step stand on one line, and with nothing to press it is the field
  alone. The sheet (`Float`) lists what goes out in
  send order (To fix, From GitHub, Your comments), what is left out (with Add on
  a suggestion or an open discussion), and the instruction, one disclosure away.
  It has no step of its own: the one that sends stays under it.
  Sending closes the sheet, and so does taking out its last item. A request
  goes out numbered, findings, then discussions quoted with their authors, then
  comments; in the task's chat it reads as a
  card of those items, and the agent's reply ends with its answer to each,
  shown as a list under the reply. A review asks for changes only while an open
  Blocker or Major would be sent.
- *Stale.* A review goes out of date only when the diff differs from the one it
  reviewed, which the next Git snapshot decides; a follow-up or retry that
  changes nothing leaves it current, and a diff back to exactly what was
  reviewed makes it current again. Any other turn (analysis, compaction) leaves
  it with no implementation run to belong to, so it becomes earlier context. An
  out-of-date review keeps its threads as earlier context, on `--panel` and
  without Ask or Dismiss; the bar says the review is out of date, so no band
  repeats it. Its findings are never sent, the person's comments still are.
- *Commits.* A commit is read as history: its change against its first parent,
  its own brief where the change's stands (Commit 2 of 3, its short hash, author
  and age, then its subject and the rest of its message, kept to three lines
  until asked for), then its files. Its lines may no longer be the code's, so
  what was said about its files sits at each file's top with its lines, what was
  said about other files does not show (a move to it opens All changes), and
  nothing is written, asked or marked viewed on it: comments, Ask and Viewed
  belong to the code now. The Diff moves to a commit, at its top, once its
  change is read, never through an empty state. The commits
  are the branch's own, first parents only (a merge of the base branch is one
  commit), at most its latest 100, numbered in its whole history.
- *Keys.* G the other mode, J/K files, [ and ] intents in the Guide and commits
  in the Diff (from any other scope, the first or the last), / the file filter,
  N/P open findings, V viewed and on to the next unviewed file, D dismiss, A ask, F add
  or take out a suggestion or discussion, R reply to the discussion, C back to
  the comment being written, ⌘↵ the request sheet and then send, ⇧⌘F the file being
  read full screen and back in the Diff (Escape returns). Every move of the
  code is the one travel (§12).

**The Guide.** The review's walkthrough of the change, intent by intent. The
review agent writes it with its findings, from the same code; Task Monki checks
it against that code before keeping any of it: every changed file sits in one
intent, with files no intent claims under a last Other changes, and every
excerpt and term points at changed lines. One scroll of stages, the overview
first; each stage is a sticky column beside its code, and the code is read in
the Diff's own file units. Its code is the change the review read, from the
base to that code, so a worktree that moved since keeps one set of line numbers.

- *Overview.* The column: Walkthrough by and the agent, said once
  for the whole Guide; the summary quoted under a 2px `--edge-raised` rule; at
  most three attention lines, each a button to where it lands: an open finding,
  led by its severity word with its file and line under it, a file it names,
  or its intent. The code column holds the map: one row per intent, its number
  `--faint`, title at 500, first sentence `--text-soft`, and its files viewed
  ("4/29"); an intent whose files are all viewed mutes. Feedback with no place
  in the change sits under Outside the change, framed as the Diff frames it.
- *Stage column.* 360 wide (320 when the code area is under 1180), 32 from the
  code, resting where it sticks while its code passes; the next stage's seam
  pushes it away, so the scroll is the transition. The title is the intent's
  chapter, at `--t-chapter` on `--lh-chapter` and centred on the line of the
  first file's head, with Ask about this intent at the end of its line; then the counter "2/3", which opens
  the menu of stages (a `Menu` 280 wide: Overview, then each intent with
  its number, a title wrapping to two lines and its files viewed, the current
  one on `--sel`); the explanation at `--t-body` on `--lh-prose`
  with its terms; at most two attention lines; then the intent's files as the
  navigator's rows, those its code shows first, at most ten, then one row for
  the rest. The file being read sits on `--sel`, whose ground hangs
  over the line that its words stand on. A column
  taller than the code area scrolls within itself.
- *Code.* The files that hold a key change or open feedback: the key change
  first under the walkthrough's caption (12/500 `--text-soft`, with the symbol
  it sits in in mono `--faint`), the lines open feedback is about, then one
  gap-style row for the rest ("3 more changes", or "211 more lines" for a new
  file) that opens below them, so nothing above moves. A new file reads as
  plain code, with no added fill or marker: its head's mark says it. The
  intent's other files (tests, fixtures, docs and generated files, unless they
  hold its key change) are one row at the code column's edge, "N more files",
  that opens them folded. The code is laid out by what was said when the
  person arrived: a comment they write while reading lands under its line
  where the code already is, a finding they settle or a discussion resolved
  keeps its lines and its place, and nothing moves; the next visit lays it out
  anew.
- *Terms* are phrases of the explanation tied to the lines that implement them,
  a 1px dotted `--faint` underline at rest. Under the pointer or the keys their
  lines take `--hover` where they are in view, with no row rendering again, and
  the tooltip names the file and lines; pressed, a term opens whatever hides
  them, travels there and marks them in the gutter on `--sel` until the next
  move.
- *Moving.* A file row, a term, an attention line, a menu choice, J/K (across
  intents), [ and ], N/P and V all move the code with the one travel; the layout
  never moves. With no file under way, as in an intent whose code shows no
  file, J and K go on from the intent being read, and V marks nothing.
  Feedback the Guide does not show opens in the Diff's All changes. G opens the Diff at the same file and line, at the same height,
  and back; it is the one way between the modes, so the Diff is never narrowed
  to an intent. While the walkthrough is of earlier code, or the Diff reads a
  commit, the line numbers no longer match, so G keeps the file alone; on an
  earlier walkthrough the Diff leads with what changed since the review.
- *Stacked.* Under 1000 of code width (the minimum window with a docked side
  panel), each column becomes a block above its code: the title, the meta row
  with the intent's files as a menu ("File 2 of 4"), and the explanation
  clamped to three lines until Show more. Once the block has scrolled away, a
  28px line holds the intent's title, its place and the file being read; it
  takes no room in the flow, comes in 6px up as it fades, and file heads stick
  under it.
- *States.* Before a walkthrough: the whole change's files by folder, whatever
  the Diff shows, each folded to its head, after any feedback with no place in
  them; the column holds the walkthrough's place: its byline, "Not written
  yet", the change's file count and lines (or why there are none: still read,
  unreadable, empty), and Run review, which says "Starting…" on itself until
  the review runs; on someone else's pull request nothing runs until the
  person asks. While the review writes it: "Arrives with the review", the
  review's latest step as one muted line, and Stop review; the bar's Reviewing
  counts the time. While a stored one is read: its byline, and still
  `--field-disabled` bars where its title, summary and first files go. When
  none could be kept: why, in a few words, and the review action. A walkthrough of earlier
  code stays as context under the bar's Review out of date and its Run review
  again, one state word and one step for the tab; the answers to the request
  sent on its code sit on their lines, and nothing new is written on it.
- *One intent.* A change with one intent has no overview, map, counter or list
  of one file: one stage whose column is the account, the byline, the summary,
  then attention.
- *Progress* is the per-file viewed check, one mark for both modes: a file
  viewed in one reads as viewed in the other while both read one code, and
  reads as new again once its change changes.

**Side panels.** A side chat (on Overview, Agent and Review, and on the Chats page)
and the Preview's chat (on Preview) are their own sheet beside the page, 360px
wide by default and resizable from 320 to 560. One button opens and closes the
panel: at the right end of the tab bar, or of the title bar on the Chats page. The
panel stays a separate sheet in every window that can hold it. A narrow window
lends it less width, down to 320, before the page would drop below 560px. Only
below that does it float over the page, sliding in 8% with the drawer curve. Its
resize edge is the sheet's own left edge; hover and focus draw a 2px line there.

With a panel docked, the two sheets read as one layout: the page's tab bar shares
the panel head's line and hairline, and both message fields end on one bottom
line. The panel's head is as high as the tabs, 40px: the chat's name with a menu of the others, Expand,
Close. On the Chats page it has no head: the bar over it closes it, and the menu beside the
chat's name holds its side chats. Expanded, the panel covers the page as one sheet with its thread in the
reading column; closing ends it. Escape closes it, and focus returns to the
button. An empty side chat shows its field alone; the placeholder says what to ask.
Each answer that the page can use carries that action at the right end of its row ("Add to my
message", "Add to request"). A question about a finding or lines of the diff shows them in
the field, over its words, with a control that clears it, and above the question once asked.

**The Agent tab is the task's chat.** Before its first message it shows what the
task asks for, as the message that it will be, and the button that sends it. The field below takes other words just
as well. The thread starts under the tab bar, which stays pinned while it scrolls;
the title row is in the window's top bar, and nothing slides away.

**The Chats page** has the list on the ground (§10) and the open chat on the sheet. Its
own step at the end of the bar is **Make it a task** or **Open task**.

**The chat of a Design is the same chat.** The canvas stands beside it, and the bar has
the layouts and the references. A turn that made a version ends in "Version 3" with its
menu at the right end of the turn's last row; one that made none says why there. The versions
stand above the canvas as one choice, each with its time and file in its tooltip, and what the
canvas waits for stands after them. While an earlier one is chosen, **Restore as new** stands at the
end of that line. A canvas without a page says why where the page would begin. While something of the page lies over the canvas, its last picture
stands in its place, so nothing changes behind a menu.

**A new chat is one field** in the middle of the sheet, with the repository and the
model in its row. **Find** (Cmd+K) is one field over the page with the chats and
Designs under it, archived ones too. A row shows the words around the place that was
found, and its repository or "Archived" at the end. **Find in a chat** (Cmd+F) stands at the top right of the thread, says
which place of how many it is at, and marks each place in `--accent-soft`, the
current one in `--accent`.

**New task's repository.** The source switch stands in place of the modal's title, with
Expand at the end (while the fields show, or while the modal is expanded). The body starts with one Repository picker, then the task's fields:
the title, which is named by the first words when it stays empty, and the
description in a composer with the model and access chips in its toolbar. Its
footer has Cancel, **Create task** and the filled **Start work**, which also sends
the first message. Work with no description (a pull request, a checkout) keeps the
chips in a row of their own under the fields. A checkout, an issue or a pull request that already
has a task stays in its list with "Has task" in its row. Chosen, it asks for nothing more, and the
filled step is **Open task**. A refined description is a `Card` under the field, with Revert and Accept.

- **The picker's rows**: the name, then the owner on its Git host in the
  interface face, or a folder's path in mono; Local only, for a folder with
  no remote on a Git host Task Monki delivers to, as a muted span.
- **Why both wait** sits at the start of the footer, as in every dialog, unless a
  notice over it says it already:
  - the text: "Needs a description", "Title too long", "Description too long";
  - the place: "Choose a repository";
  - what settles: "Connecting…", "Refining…", "Loading models…", "Models
    could not be loaded", "Choose an agent", "Choose a model", "Adding
    files…";
  - files: "Remove the files that failed", "Remove attachments first".
  The ⌘↵ hint shows only when the work can start, never beside Retry
  creation.
- **A creation with no answer** says "The task may have been created." and
  what follows: "Retrying sends the same one.", or "It would be on the Tasks
  page." when no retry is possible.
- **A New task with nothing to fill in** says one fact in `--muted` body type
  where its fields would be, such as "No repositories". The footer's primary
  becomes the one step that resolves it (Choose folder), or goes when none does.
- **Inside a notice**, a ghost action such as Retry takes the notice's ink.

New Design is one composer in the middle of the sheet; what it starts from is a chip in
its toolbar, as the model is.

---

## Appendix C — where things live

- **`tools/build-themes.mjs`** — the six seeds per theme, emission, and
  `--check`. The only file where theme colour is authored.
- **`tools/theme-derivation.mjs`** — the derivation as pure functions: the
  heights, the ink solver, the measurement pass. No I/O, so it is unit-testable and
  readable on its own.
- **`themes.css`** — generated; what the app loads. Four themes as
  `[data-theme][data-mode]` blocks, plus `--font-*` and `--r-*`.
- **`theme-tokens.json`** — generated; same data plus seeds, contrast floors and
  measurements, for tooling.
- **Appendix A** — the binding element → token map. First place to look when
  building anything.
- Visual reference: the theme direction board and theme picker in this project.
  The picker is the reference integration — it sets `data-theme`/`data-mode` on
  `<html>` and computes no colour of its own.
- **`docs/design/THEMES.md`** — how themes are authored and derived, the floors
  every token is held to, and the generator workflow.
