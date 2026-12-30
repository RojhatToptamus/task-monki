# Task Monki: interface guide

This guide is for everyone who builds the interface, a person or an agent. It holds the rules, and
each rule stands in one place. The values are tokens, and the parts already use them.

A control that a newcomer adds must look, read and stand as if it had always been there.

| What you look for | Where it is |
|---|---|
| Each part, its properties and their values | `docs/design/PARTS.md`, written from the code |
| Each part with all its states, in both modes and four themes | `npm run dev:renderer`, then `/src/dev/parts.html` |
| What each page shows, and in which order | `docs/design/PAGES.md` |
| How a theme is made, and the contrast that it keeps | `docs/design/THEMES.md` |
| What a stage of the work needs from the person | `docs/PRODUCT_WORKFLOW.md`, "UI priority" |

---

## 0. What decides

If two sources disagree, the higher one wins. Never take the middle.

1. This guide and the tokens decide how a thing looks: its size, type, color, corner, space and motion.
2. The parts and the shipped pages decide what this guide leaves open. Match the closest one.
3. A drawing or a request decides what is shown and where. It never decides a size or a color.
4. Your own judgment comes last, inside the limits of §16.

If the app contradicts this guide, follow the guide and report the difference.

---

## 1. How to design a change

Do these steps in order for every change, from a new page to a button that moves.

1. **Name the moment.** Which stage of the work is this, what must the person know, and what is their
   next step? Write one sentence for each.
2. **Find the shipped pattern.** Open the app and find the closest page of the same kind (§11.1). Use
   its parts.
3. **List each element and its job.** Delete an element whose job another one already does.
4. **Place it** by §4: on the thing that it changes, in space that this thing already has.
5. **Let the place size it** (§3). Nothing is larger or heavier than what stands beside it.
6. **Write the fewest words** by §5. Then remove one more.
7. **Define every state** by §6: at rest, pointed at, pressed, in focus, held and why, pending, empty,
   failed, out of date, and with the longest real content.
8. **Define the motion** by §12. The normal answer is none.
9. **Pass the quality gate** (§15) in the running app.

---

## 2. Principles

1. **Meaning before decoration.** A card, a line, a shadow or a color answers one question: what does
   the person learn from it? If the answer is nothing, delete it.
2. **One fact, one owner.** A value stands once on a page, in the place that has the authority to say
   it. Said twice, it reads as two facts.
3. **An object on a ground, not an outline.** Light and shadow show that a thing lies above the plane
   under it.
4. **Quiet by default, loud on purpose.** Color, weight and motion are a budget. Spend it where the
   person must act.
5. **Both modes are first.** In dark mode a higher thing is lighter. In light mode an object is white
   on a quiet ground, and a soft shadow lifts it.
6. **Tell the truth about state.** Nothing old looks fresh, nothing still looks busy, and nothing is
   held without its reason.
7. **Room to read, density to scan.** Where a person reads or decides, things have room. Code, diffs,
   menus and long lists stay close together.
8. **A desktop app, not a web page.** No banners, no centered columns of text, no bounce.
9. **Facts, not instructions.** A sentence has a place only if it changes what the person decides now.
10. **One app.** A thing that looks better alone and different from its neighbors is a fault.

---

## 3. Scale

A thing gets its size from the place that holds it, never from how it looks alone. The parts do this by
themselves (`place.css`). The table says what the places give.

| Place | Its height | Controls in it | Sign | Words |
|---|---|---|---|---|
| Head of a page | | 36 | 16 | 28 title |
| Tabs, the bar under them, the head of a panel | `--h-bar` 44 | 28 | 16 | 13 |
| Name of a group | `--h-toolbar` 28 | 28 | 13 | 13, `--muted` |
| Row of a list, everywhere (§10) | 36, 44 with a control or a character, 60 with a second line | 36, and 28 beside a page | 16 | 15, and 13 for what stands beside the name |
| Row of a table | `--h-row-tall` 56 | 36 | 16 | 13 |
| Head of a table or a file | `--h-row` 40 | 28 | 13 | 13 |
| Row of a menu | `--h-row-dense` 32 | 28 | 13 | 13 |
| Line of code, and code that is folded | `--lh-code` 18; 28 | a mark in the gutter | 12 | 12, code |
| Place of a decision: a form, a dialog, a card with steps | | `--h-control` 36 | 16 | 13 |

- A control is 36 high where a person decides and 28 among tools, never lower. One row has one height.
- Reading text has one column, at most `--w-read` (640) wide. When a panel opens, the column keeps its
  width as long as there is room. The list closes first, and the column gets narrower last.
- A height or a size that is written as a number is a fault, as a color is.

---

## 4. Placement

A thing stands where its effect is, and a fact stands where its owner is.

| Thing | Where it goes | Never |
|---|---|---|
| The title of a page | the head of the page. Where the page needs the room, its first line. Where a list beside it says the name, there alone | in two places at once |
| The one main action | where the eye ends: beside the title of its page, the right end of a dialog, or the card that asks | between secondary actions |
| An action on one thing | on that thing: its row, its head or its menu | in a bar away from it |
| An action on a line of code | in the gutter | in a column that pushes the code |
| A link to another view | the right end of its section's name | inside a text |
| A state | once, at its owner | as a badge, a title and a label together |
| A count | beside what it counts | on a tab, or over a sign |
| Why a step waits | beside the steps, once | in a tooltip alone |
| A rare or a forced action | last, in a menu | before the main one |
| An action that destroys | last in its menu, after a line. In a question, Cancel stands before it | as a filled red block |
| What is shown, and how | the bar: what at the left, how at the right | inside the content |

- **Use the space that is there**: a gutter, a head, a menu. A new bar, column or row is the last choice.
- **The same thing stands in the same place everywhere.** Declining stands before accepting, and the
  main action stands last.
- **The steps of a card stand under its text.** On a page they begin at the left, with the main one
  first. In a chat and in a dialog they end at the right, with the main one last.
- **A list stands beside its page, on the ground.** Its row says no state that the
  open page says.
- **One button opens and closes a panel**, at one place. When a panel opens, no step moves.
- **What asks lies on the field that answers it** (`Ask`): the two are one raised body, with one hairline between them.
  The question leads, its reason stands under it, then what it is about. Up to three short answers are buttons on that
  line. More of them, or longer ones, are rows with their keys. The approval of a command and a right keep every word.
- **A reader at the end of a chat stays at the end**, however fast words come. Their first step up leaves
  it, and then nothing that comes moves what they read.
- **What the title carries moves with the title.** A fact that the page itself says stays there.

---

## 5. Words

The best label is no label. Ask in this order before you write:

1. Does a sign, a state, a position or the control already say it? Then write nothing.
2. Does it change what the person does next, or prevent a likely mistake? If not, write nothing.
3. Is it a fact about this thing now? Then write one short fact.

**Rules**

- A title says what is true. A button says what it does: a verb and its object ("Delete branch"), never
  "OK" or "Submit". Sentence case, without a period at the end. An "…" stands only on a state that is
  under way ("Saving…"). A label does not change under the pointer.
- One fact in one line. Two facts are parted by space, a column or ink, never by a dot, a dash or a
  slash. No em-dash stands in the interface.
- One state has one word, the same on every page.
- A fact that is true for many rows is said once, over them.
- An empty place says one fact ("No findings"), never what it is for. If one step fills it, that step
  stands beside the fact.
- Why a step waits is said in a few words ("1 of 2 answered"). If there is nothing to act on, hide the
  step (§6.1).
- A field has a name. The placeholder is an example or a short request, never the name.
- Name the role ("the agent", "the reviewer") or the name that the data gives, never a company.
- Numbers are digits ("2/7", "3 files").
- Never "Click", "Please", "successfully", "Note:", an exclamation mark, an emoji or a word of
  advertising.
- The words of a program or a person are quoted, with their source.
- An error says the real cause, who can end it, and the one step for that. Words that fit many causes
  stand only for an unknown cause. No internal word reaches an error: a `UserFacingError` shows as it is
  written, and every other one says which step failed, with its own words under Details
  (`src/shared/userFacingError.ts`).
- A person is shown by their name. Without one, the part of the address before the @ stands in, with
  the whole address in the tooltip.

| Do not | Do | Why |
|---|---|---|
| "Viewed" beside a checkbox that has a tooltip | the checkbox | its state is the fact |
| "Nothing to send" beside a step that waits | the step that the moment needs | it explains an absence |
| "Ready, request changes or finish" | "Ready for review" and two buttons | a state and an instruction in one line |
| "Paste or drop files" in a field | the sign for adding, with its tooltip | it explains a control |
| "Completed" under an answer | its time | the absence of an error says it |
| `main · a1b2c3d` | `main` then `a1b2c3d`, 8 apart | one fact in one span |

---

## 6. States and behavior

### 6.1 Show, hold or hide

- **Hide** a step that the person cannot take now and does not look for.
- **Hold** a step that they expect but cannot take yet. It keeps its place, takes the focus and says why
  (`held`). `disabled` is only for the moment in which another step runs.
- **A control that looks ready succeeds.** Find out before the press, not after it.
- A step that runs shows it on itself, keeps its width and takes no second press. The other steps stay
  ready if they do not conflict with it.

### 6.2 No empty start

Choose the first view, filter or tab from the data, so that it shows something. A choice that shows
nothing is not offered, and a section without content is not drawn.

### 6.3 Nothing shifts

- Words that change never move an edge. They have their own column, or stand after the fixed things.
- Numbers that change have digits of one width and room for their largest value.
- A label that changes keeps the width of its longest form.
- What shows under the pointer has its room at rest.
- **A surface opens at its final size**, in its first frame. What is known stands there for real: names,
  tabs, fields, buttons. Only what is not known waits, in its place.
- **Read early, and keep what was read.** A page that opens again shows what it last showed and is read
  again in place.
- A part whose size is not known draws no frame, and what stands under it comes with it.
- An empty place, an error and its step stand in the frame of the loaded state. A page that holds
  nothing says it in its middle, as a heading.
- What arrives above the reading place does not move what the person reads.

### 6.4 One truth

Every page reads a state from the same selector. If two pages disagree, repair the selector.

### 6.5 What a control does

- **One press chooses, Enter or a double press opens.** A press on a row never changes data.
- **The pointer reveals and moves nothing.** What shows under the pointer is also in a menu or on the
  page of the thing.
- **An answer comes in the next frame.** A control shows that it is pressed at once, and the result, or
  what stands in for it, follows within 100 ms.
- **What a person writes appears at once**, where it will stay. If it does not arrive, it stays with its
  reason and a way to send it again. Nothing that a person wrote disappears without their step.
- **One control for one action.** An action that changes with time (send, then stop) is one control with
  two states.
- **Pending waits, then stays.** A mark of waiting shows after `--motion-wait` and stays for
  `--motion-hold`. It stands on the thing that waits, never over the page.
- **A setting is saved as it changes. A form is sent.** No toast says that a setting was saved.
- **An answer lands where the step was, once.** An error stands at the control that failed until the
  person acts or the cause ends. A toast is only for a result that the person cannot see from where they
  are. One toast shows at a time.
- **A choice survives** a new reading, a filter and a panel that opens. A list comes back at the place
  where it was scrolled to.
- **A tooltip is for a name and its keys**, never for something that a decision needs. It goes as the pointer
  leaves its sign.
- **The arrow is the pointer everywhere.** Text has the text pointer, and a handle has its own.
- **One main action on a page.**

### 6.6 State and progress

- **In a list, a state is a word** in `--muted`. One thing has a sign: that only the person can answer, or
  that it failed. Good news and work that goes on are only words, so the sign keeps its meaning.
- **One tone for one thing, on one element.** The badge has it or the word has it, never the border too.
  The waiting tone says that the person owes a step, the red one that something failed, and the accent
  that work runs. Everything else is neutral.
- **Work is shown, and nothing spins.** Work under way has a half-filled circle that stands still. One
  line of live words on a page names the step and takes a quiet sweep of light, with the time beside it.
  The time counts the work alone, not the wait for the person.
- **A first reading has the layout of the page.** Bones stand only where data is missing, after the
  pending delay, one step from their ground. The region says "Loading" once to a screen reader.
- **A cause and its step stand together.** What waits says why, with the step that ends the wait beside
  it.
- **Finished work is one line that opens.** It names what was done.
- **A checklist is read by its marks**, a check, a dot and a ring. It is the one list whose state is a
  shape.
- **A changed file is read by its mark** (`FileMark`): new, deleted, or what kind of file it is.
- **Progress comes from what was observed.** Never make up a step, a percentage or a reason.
- **Out of date is said once**, with the one step that brings it up to date.
- What a program wrote about itself stands behind a line that opens.

---

## 7. Color and tokens

### 7.1 The rule

**No color stands in a page or a part.** Each one is a token. If a token is missing, add it to the
generator, in both modes (`docs/design/THEMES.md`). Never edit `themes.css` or `theme-tokens.json`, and
never choose a value for one theme.

A token with a wrong name gives no warning. The property is empty, and the thing disappears.

### 7.2 Planes and heights

A person tells four heights apart: the window, the sheet, an object that rests on the sheet, and what
floats. Each has its plane. A height above the sheet has one shadow token, which holds its edge, its
light and its shadow.

| Token | What it is | Its shadow |
|---|---|---|
| `--ground` | the window: the corner, the rail, and a list beside a page | |
| `--panel` | a list in a page, folded code | |
| `--well` | code, and what a program wrote | |
| `--surface` | the sheet and the panel beside it | |
| `--reference` | facts beside the work | |
| `--card` | an object on the sheet | `--shadow-card` |
| `--control` | what a person presses | `--shadow-control` |
| `--overlay` | what floats | `--shadow-pop` |
| `--dialog` | a dialog, over `--scrim` | `--shadow-modal` |

`--field`, `--hover`, `--press` and `--sel` are no planes. Each is the ink of the theme, thin, over
whatever lies under it. Never cover other content with one of them.

- **What a person presses is raised, and what they fill in is flat.**
- **What a person works on, decides, presses or picks up is an object**: a task on the board, a question with its
  answers, the next step of a task, the file that is read, a page that runs, a field.
- **What a person reads or opens is flat, and what they set is an object.** A list of files, of chats, of places and of
  what is past has no light and no shadow. A group of settings lies on one raised card.
- **Each page has at least one object, and one leads.** Of five questions that wait, the first is the object and the
  others are rows.
- **Cover the words** of a page, in dark and in light. The planes alone show what belongs together and what one can
  press. A new page is never less solid than the one that it replaces.
- An object takes `--light-card` as its background image, the quiet light on its upper part in dark
  mode. A plane that shows another page takes none, because on a large plane the light shows as a stripe.

### 7.3 States

No state changes a size, a border or a place.

| State | How it looks |
|---|---|
| pointed at | The ground comes by one step, and the ink goes to full. In a list both come and go at once. Words in a line answer with their ink alone. A chosen thing keeps its ground. A field of many lines does not answer. |
| in focus, by any way | A field gets `--field-focus` and the neutral rim `--field-edge-focus`, never a hue. |
| in focus, by the keys | The 3px halo `--focus-halo` is added to the shadow that the thing has. At an edge that clips, it lies inside (`--focus-halo-inset`). Words without a ground take a 2px line that stands clear of them. A press of the pointer never shows it. The mark stands on the document's root, so a menu and a toast have it too. |
| pressed | `--press` over the ground that it has. |
| chosen | `--sel`, two steps where the pointer gives one. No edge, no shadow and no hue. |
| held or disabled | `--field-disabled` and `--text-disabled`, flat. Never an opacity, because it takes the reason away too. |

A thing that nobody can press does not answer the pointer. A rule for the pointer sets
`background-color`, never `background`, or it removes the light and the press.

### 7.4 Ink

Words have two inks. What leads has `--text`, and all that stands beside it `--muted`: facts, help,
placeholders, what was read. What a program wrote is read, so it has `--text`. `--faint` is for signs
that nobody reads. A hue that sets words is its `-ink` form, and it says that the person is needed or that
something failed.

### 7.5 Lines, shadows and focus

At rest an object, a control and a field have no line. Their plane and their shadow say where they are.

| Line | What it belongs to |
|---|---|
| `--hair` | a division inside one plane, and the seam of two planes |
| `--field-edge` | the rim of a field: clear at rest, a real line with "more contrast" |
| `--edge-raised` | a thing that only a line shows: the bar of a quote, a file in a diff |
| `--edge` | a handle and the thumb of a scroll bar |
| `--control-edge` | a control that nothing else shows: an empty checkbox, a switch that is off |

- Where the plane changes, no line stands. Two lines within 14px are one too many.
- A shadow token stands alone. A rim beside it is a second edge.
- A person sees the object, never the effect. No glow, no blur and no shadow in a color.
- With "more contrast" each field, control and object has a 3:1 edge. The tokens do it.

### 7.6 Accent and state

`--primary` is the strongest neutral and belongs to the one main action. `--accent` is for focus
and work that runs. A link has the ink of its words and a line under it. `--waiting` needs the person, `--blocked` failed, `--verified` succeeded, and
`--idle` is neutral. Each has `-ink` for words and `-bg` for a ground.

A hue on the edge of a control says something about its value: it is wrong, or it is about to change.

### 7.7 Before you add contrast

Name the question that the person asks at that moment. One treatment answers one question.

| The question | What answers it | What does not |
|---|---|---|
| Can I write here? | the quiet ground of a field | a border |
| Can I press this? | a raised control | a gray box with a gray outline |
| Does this react? | one step under the pointer | a shadow, a hue |
| Where am I? | `--sel` | a stripe, bold words |
| Did it work? | one tone on one element | a tint on three |
| What is on top? | its plane and its shadow | a lighter outline |

### 7.8 Color of code

`--syn-*` gives code three hues and one quiet ink, the same in every theme: structure, values, names,
and comments. Other words of the code are `--text`. The hues are far from the hues of a state.

---

## 8. Type and signs

### 8.1 Families

`--font-ui` for the interface and `--font-mono` for strings that a person copies or compares: paths,
branches, commits, commands. A name, a count, a time and a value of a setting are never mono. Both faces
come with the app. Size and ink make the order, not weight: words are 400, a heading and the words on a
button 500, and the title of a page 600. Two names beside each other never differ in weight.

### 8.2 Scale

| Token | Size | What it is for |
|---|---|---|
| `--t-title` | 28 on 36 | the title of a page |
| `--t-heading` | 18 on 24, medium | a heading in a page, a card, a dialog or a text |
| `--t-read` | 15 on 24 | what people read at length, and the field for it |
| `--t-body` | 13 on 20 | everything else |
| `--t-code` | 12 on 18, mono | code alone, which looks as large as words of 13 |

- Things of different rank differ by a whole step, or they share a size and differ in their ink. One pixel
  is no step.
- Line boxes are whole pixels (`--lh-*`). Only text of many lines takes `--lh-prose`.
- Numbers in a column, or numbers that change, have digits of one width.
- Times follow the clock of the system, with the date where the time alone can mean another day.
- Words are never in capitals, never centered in a paragraph and never italic, except in a quote.
- A name that is too long ends in "…", with all of it in the tooltip. A path never breaks in a word.

### 8.3 Signs

**One set, drawn for this app** (`iconSet.ts`). `Icon` draws each one from its name and its size. One
idea has one drawing in the whole app. A state changes its color or its direction, never its shape. No
other set, no emoji and no drawing in a page.

- **Each sign shows a real thing with its own outline.** They share the line, the softness of the
  corners and the height. No trick repeats from sign to sign.
- The large drawing has a grid of 20 and serves 16. An object reaches from 3 to 17. A frame is 15
  by 14 with corners of 3. A page is 11 wide with corners of 2.3. A round thing goes a little past the
  height.
- The small drawing has a grid of 16 and serves 12 and 13. An object reaches from 2.5 to 13.5.
- Ends and joints are round. Two parts that meet leave a gap of about 1.5 units. A cross, a check or an
  arrow is smaller than an object.
- Only Stop, dots and the marks in two rings of a state are solid. Never a letter, a sparkle, a robot or
  a gradient. A pen is a Design, so Edit has no pen.
- `iconSet.test.ts` measures each drawing.
- A sign is 16 where it stands alone and 13 beside words, and 12 in a mark of 16. One line at every size
  (`--icon-line`).
- Beside words a sign has the ink of the words. Alone it is `--muted`, and `--text` under the pointer or
  while it is on. A color says something, or it is absent.
- A sign alone has a name for a screen reader and a `Tooltip`. If words beside it say the same, drop it.

**An agent has its name and no sign.** Only the list where a person looks for the company of an agent
shows its `Mark`, the owner's own file, not changed
(`src/renderer/assets/provider-marks/README.md`).

**A bot has a character** (`Character`), because it stays and works for the person. It is the only drawing
that is alive, and where it stands there is no mark of work. Beside it a state is a word or a sign, never a
second face. In a list it is a picture, and so is each one of several on a page (`Sits`).

---

## 9. Space, corners and lines

Space comes from one scale: **2, 4, 8, 12, 16, 24, 32, 48**. What belongs together stands at most half as
far apart as what does not, so space alone shows the groups.

| Between | Space |
|---|---|
| Rows and buttons whose grounds can show beside each other | 4 |
| A sign and the words of its button | 8 |
| Things in a card | 8 to 12, and 16 between its parts |
| Cards; lanes; fields of a form | 16; 24; 24 |
| The head of a page and its first thing; sections of a page | 24; 48 |
| What one person said and the next; what is read and the field under it | 32 |

Each corner has one job:

| Token | Size | What has it |
|---|---|---|
| `--r-2xs` | 4 | a mark, a checkbox, a key |
| `--r-xs` | 6 | a badge, a row in a menu or a list |
| `--r-sm` | 8 | a button, a field, a file |
| `--r` | 10 | what floats |
| `--r-md` | 12 | a card, a sheet, a panel, a field for a message |
| `--r-lg` | 14 | a dialog |

- A corner in a corner is smaller: the outer one less the space between them.
- A corner follows the smallest height of its thing. Under 40px it is `--r-sm` or less.
- A row, a head or a band that fills its container has no corner. The container cuts it.
- If the content of a container paints to its edge, the edge is a 1px border with `overflow: clip`. A
  shadow inside would lie under the content.
- A head that stays while its content scrolls is square, paints the ground of its host and has only a
  `--hair` under it.

### 9.1 Fixed sizes

| Thing | Size |
|---|---|
| Window | opens at 1152 by 720, never under 880 by 576. The first zoom is the step at which a full window shows about 1440 by 810 |
| First line of the window, and the rail | 44 high; 72 wide |
| Page | 8 of the ground around it, and between it and a panel. Its title begins at 52 from the top of the window |
| Gutter of a page | 48, and 32 in a window under 1280. The room of a scroll bar is part of it |
| List beside a page | 288, from 240 to 420; in Settings 232, and 176 in a small window |
| Panel beside a page | 0.4 of the room, from 320 to 560. The page keeps at least 560, or the panel floats |
| Work beside the chat of a task | a little more than half of the page, from 440. The chat keeps at least 440, or the work covers it |
| Canvas beside the chat of a Design | what the chat leaves, from 460. The chat has 380, from 320 |
| Column of the Inbox and of Previews | 640 |
| Dialog | 440 a question, 640 a form, 880 a file, 520 Find |
| Menu | 256, 288 with choices, 400 for commands and files, and as wide as the field under a field |
| Text of a page of settings | 880 |

### 9.2 Lines

- **A page has one left and one right line**, its gutter. The title, the tabs, the bars, the content and
  the foot stand on them.
- **What has a ground stands on a line by its edge, everything else by its ink**: words by their
  letters, a sign by its drawing. The ground that shows under the pointer hangs over the line
  (`--p-hang`).
- **In one column all grounds share an edge, and all words share another.** In a list no sign, no picture
  and no indent stands before a name. What a row says about itself ends on the other edge.
- **A thing has one inset, the same at both ends**: 32 around a dialog, 24 in a card, a field for a
  message and a notice (`--p-inset`), 16 in a panel and a small card, 12 in a control and a row.
- **Words after a sign begin on one line.** A sign of 13 takes the place of one of 16.
- **Words of two sizes in one line share a baseline** (`.p-small`). Signs and controls beside them stand
  in the middle.

---

## 10. Parts

A page is made of parts. They live in `src/renderer/parts`, and only they draw. A page puts them
together and passes data and actions. It has no element, class, style or stylesheet of its own.

- **The set is closed.** `docs/design/PARTS.md` lists each part, its properties and their values,
  written from the code (`npm run write:parts`).
- **The place decides.** A container says how high its rows and controls are, and whether a plain step
  has a ground (`place.css`). A part has no option for its size. The size of words is a role that the
  page names (`Text`).
- **Three questions decide the ground of a thing.** The first yes counts. Does the person act on it, or
  set something in it? It is raised: `Card`, `Composer`. Is it reference beside the work, or a list of
  places? It is quiet: `Group`, `SideList`. Did a program make it? It is output: `Code`, `Diff`, `Frame`.
  With three times no it stands on the page: `Section`, `Text`, `Quote`, `Field`.
- **No box in a box.** A `Card` and a `Group` hold no other box. A form stands on its page or its dialog,
  because each field has a ground. Output can stand in a box.
- **Something new needs two places** that the parts do not answer (§16).
- **Find an element by its role, its name or a reference.** Where none tells it apart, mark it with
  `piece`, in the code and in a test. Never find it by its class.

`npm run check:themes` holds these rules.

**Buttons.** Three looks: main (one on a page), plain, and danger. The step decides the look, and the
place does the rest:

| Place | Height | A plain step |
|---|---|---|
| A page, a dialog, a card, a list of settings | 36 | has a ground |
| A chat, a table, a row with more than words | 28 | has a ground |
| A head, a bar, the tools of a field, a notice | 28 | has none until the pointer |
| A line of words | 28 | has none until the pointer |

A step in a sentence is a `Link`. A control in a bar that shows a value is a chip: the value and a small
arrow.

**Fields.** A field has its name over it, and help or an error under it, in one place (`Field`). Fields
of one line, selects and chips in a form have one height and one look. A field of a page's own search has
no rim.

**Choices.** `Segmented` for two to four that fit on one line. `Select` for more. `Checkboxes` where any
number can be chosen, and `SelectList` where a person reads them all to choose. `Switch` for on and off,
at once. A control is as wide as its widest value.

**Menus.** One panel for every menu, select and list of suggestions.

- All words stand on one left edge. Signs stand before the words of every row or of none.
- One ground marks the row that the pointer or the keys are on. What is chosen has a check at the right.
- A note stands at the right end of its row. A row that cannot be chosen says why there.
- Space and a quiet name part groups. One line parts things of another kind.
- A list without an end has a search from 13 rows on. It shows first what most people pick, and the rest
  behind one row.
- Escape clears the search, then closes. The focus goes back to the control.

**Lists.** There is one row, the same in every list (`Row`). A list is no box: its rows stand on the page, or on the
card of a group of settings, and no line parts them.

- The name leads. At the end stands one thing: a word, a number, a step, or a sign. The mark of a company and a
  character stand there too.
- A second line stands only where a person needs it before they open the row: a question, or why it waits.
- What was read, what is over and what goes on by itself steps back to `--muted`. So the few rows that are new, or
  that need the person, lead a list of any length.
- The whole name shows beside the row, never over it, and only where it is cut.
- What belongs to a group stands under its name. Past things are a group that is folded, not a row.

**Tables.** One raised card holds things that are compared. Its rows are 56 high, with a `--hair` between them.
The name takes the room that the facts leave, and numbers stand under each other by their last digit. A list of
cards is almost always a list of rows.

**Settings.** The settings of one group lie on one card (`SettingsList`). One setting is one row: its name, one line
under it, and its control at the end. The line
also says why the control cannot work.

**What opens.** `Disclosure` opens what stands under its line, with an arrow before its words. A row
opens as a whole, with the arrow at its end.

**States.** `State` is a badge on a card or alone in a line, and a word at the end of a row. A count is
quiet text, never a badge.

**Notices.** `Notice` stands in the place that it is about, in its tone, with its one step at its end.
Red says that something failed, and amber that something needs the eye of the person. The error of a
field stands under the field.

**Over the page.** A panel beside the page is for detail while the list stays in use. A dialog is for a
question that stops the work, or for making one thing. A page is for everything that a person can link to
or spend minutes in. No dialog opens over a dialog. A dialog has its title, its content that scrolls, and
its steps in the foot. The step that closes it stands first there, and without a foot it stands in the
head.

**Destroying.** Undo is better than a question. Ask only if nothing brings it back, and name the thing in
the button.

**Chats.** The result leads. Who said something is read from its place: the person's words stand at the
right on `--bubble`, and the words of the agent run down the column. Each step is one quiet line that
opens where it has more to show. The last row of a turn has Copy at the left and its files at the right.
While words are written, a mark that is open reads as closed, and what can still become several things, such as
the first bar of a table, waits until it is one. A table shows all its columns: a long cell reads on several
lines, and the columns stand still while rows come.
Words that a person selects in an answer have one step beside them, Reply. It writes them into the field as a
quote, under what stands there.
A card on a page that asks has the still mark of waiting before its title. What asks at a field has none, because its
place says it. Either fills only the step that accepts.

**The field for a message** takes words in every state. Enter sends and Shift+Enter makes a line. Its
button is an arrow, or a square while the agent works and nothing is written. It has one line and grows by lines, with
its tools beside the last one. The chat does not move for it: the field lies over its end, and the chat can be
scrolled free. In a narrow place the tools stand under the words. One button has the agent, its model, its effort
and its access. It names an access that goes further than asking the person, and that name is never cut. Its menus never cover its
words. The keys show no halo there, because a person writes in it all the time. Its ground stays calm under
the pointer. In a new chat and a new Design it stands at the same place and takes the focus as the page
shows, but never from a dialog or from words written elsewhere. What is said under it begins with its
words. Every field keeps its words and files through a move to another page and through a failure.

**Lists of chats and Designs.** A bot stands over the groups with the work it leads, first what needs the
person. No row moves while the pointer or the keys are on the list. In the narrowest list a name comes before
the word for its state.

**Choices in a sentence.** A page that is read says its settings as sentences. What can be changed is a word
there, over a dotted line (`look="word"`), and opens its menu. The sentence stays right with every
choice. A list of settings has rows and fields.

**Values.** A row of values over time is one line (`Trend`), and a share of a whole is one bar (`Meter`). Both
have their numbers in words beside them, and neither has a color of its own.

**Files.** One file is one tile with its sign, its name and one fact. A picture is the picture. A place
that takes files shows it while a file is over it, with the ground of a field in focus and a line in the
accent.

---

## 11. Layout and shell

### 11.1 Kinds of page

Choose one and do not mix them.

1. **A list and its detail.** The normal page for a collection. The list has its own scroll and keeps
   its choice.
2. **One sheet.** One subject with its own head: a task, a run, a document.
3. **Settings.** The places in a list beside one column of rows.
4. **A chat and what it is about.** The chat is the page. The work of a task, the canvas of a Design or what a bot holds
   stands on a sheet beside it, which opens and closes at the end of the first line and can take the whole page.

A page has one head: its title, at most one line of facts under it, and its steps at the end of the
title's line. What a collection is narrowed to is one menu
beside its title (`beside`). A tab never says what a group or a lane says already. No path of links stands over a page,
because the rail says where the person is.

### 11.2 The shell

- **The window is the ground, and it has no bar.** Its corner has the window's own buttons, then Back and Forward.
  Under it stands the rail, and beside that the list of a page, both on the ground.
- **A page is a sheet with the ground around it.** What opens beside it is a sheet of its own.
- **One line at the top moves the window.** Only names and steps stand on it, across the corner, the list, the page
  and a panel. Nothing that scrolls passes under the corner, and no step stands under the buttons of Windows and
  Linux. Those buttons have one opaque color, the one of the page, so there the last sheet goes up to its corner.
- **The first line of a page has the name of what is open only where nothing else shows it**: its list is
  closed, or its content takes the room of a head. A sheet that covers the page has that name in its place. With more than one project it always
  says where an open chat works. Its steps and its menu stand at
  the end, and keep their places when the list opens and closes.
- **The step that shows and hides a list stands after Forward**, whether the list is open or not. What the
  list is worked with, New and Find, stands at the end of the list's own first line.
- **What is true for every page stands at the foot of the rail**: Settings, an update, and which computer
  shows, with its name.
- **Back and Forward stand at one place on every page.** They lead through what the person saw: a page, a
  project or a saved view of the board, a task with the view that they left, a chat, a Design. One that is gone is skipped.
- Projects are managed in Settings. Where one is chosen, a new one can be made, and nothing else.
- An edge between two panels is a handle, also for the keys.
- **One thing scrolls.** The head and the field for a message stay.
- **A change of tabs moves nothing around it.**
- **Layers** have one order: content, a head that stays, a panel, a menu, a tooltip, a dialog, a toast.
  Escape closes the top one alone.
- Widths, open panels, the order of lists and the theme stay as the person left them.

### 11.3 In less room

- **Room gives way before content.** In a window at most 640 high the room over a title, over the
  first thing, between sections and in a card is one step less.
- **Drop, do not shrink.** The list closes first, then the panel floats, and the main thing keeps its
  size. Nothing hides the main action at the smallest window.
- A row of tools moves its last ones into a menu. It never wraps, and the main action never moves there.
- A choice in segments becomes a menu before its words wrap.
- Cards go from three columns to two and one. The lanes of a board stay beside each other and scroll.
- A table drops its least important column first.

---

## 12. Motion

Small and fast. Motion shows where something came from or that work runs.

- **Only `transform` and `opacity` move.** A height or a place changes at once. Color has its own clock
  (`--motion-fast`).
- What enters eases out (`--ease-out`). What moves on the screen eases at both ends (`--ease-in-out`). A
  panel has its own curve (`--ease-drawer`). What leaves is faster than what enters
  (`--motion-leave`).
- **What happens many times an hour has no motion**: a change of tabs, a line that opens, everything that
  a key starts, and what is there when a page opens.
- One place does it for all: `presence.tsx` for what enters and leaves, `expandMotion.ts` for a new size,
  `travel.ts` for a move to another place in code. Each can be turned around while it runs.
- With less motion the durations are 0, and only color and opacity change.

| What moves | From | Time |
|---|---|---|
| A press, an arrow that turns, a tooltip | 0.97 of its size; a quarter turn | `--motion-small` 120 |
| A menu | 0.97, from the middle of its control | `--motion-standard` 180 |
| A dialog | 0.97, and the scrim fades | `--motion-modal` 220 |
| A panel that floats, or takes the whole page | 8% from its edge; its old box | `--motion-slow` 280 |
| The content of a panel beside the page | it fades in, and the page makes room at once | `--motion-small` 120 |
| A toast | 8px up | `--motion-toast` 240 |
| A character that changes its size or its page | where it stood, on its edge all the way | `--motion-ride` 620 |
| A thing that changes its place, a list beside a page | where it was | `--motion-move` 200 |
| A move to a place in code | from at most one page away | `--motion-travel` 200 |
| A mark of waiting | nothing. It shows after 300 and stays for 500 | `--motion-wait`, `--motion-hold` |

**The mark of work** (`Mark`) is the one thing that moves without a step of the person: a small pile of
tiles with one free place. Its light sweeps over the words beside it. It stands still when the person is
needed, when the work is done and while it is out of sight.

**A character stands on something** (`Perch`): the edge of a field or a card, with its shadow and its light on
it. What moves the edge moves the character in the same frame. It never floats, covers no word and is
never cut. Only what really happens moves it: it has one drop for each agent that works, and at rest nothing is
drawn.

---

## 13. Accessibility

- The order that a person sees, the order in the code and the order of Tab are one.
- The focus always shows, and it goes back to the control when a dialog or a menu closes.
- Every action works with the keys. Arrow keys move in a list or a group, and Escape closes the top
  layer. Enter never sends while a word is being composed.
- In a chat, Page Up and Page Down turn its pages from the field too, unless the words there scroll that way.
  A page is what can be read: what fades out at the foot comes again on the next one.
- A table or a block of code is a stop for the keys only while it scrolls.
- Color is never alone. A word or a shape stands beside it.
- The tokens hold the contrast (`docs/design/THEMES.md`).
- What changes without a step of the person is read out: work that ends, an answer that comes.
- Words, code and names can be selected and copied.

---

## 14. Details

- A sign stands in the middle of its button, within half a pixel, and its size lands on whole pixels.
- Words of one line stand on a whole-pixel line box, and the height comes from the height token.
- Nothing comes from the browser by accident: no 16px text, no bold, no blue link, no native arrow.
- Words in rows under each other begin on one line.
- An action that destroys never has the focus when its dialog opens.

---

## 15. Quality gate

A change is done when each line is true and the pull request says how it was checked.

1. **Real app, real data.** Run the desktop app from this branch with a fresh profile
   (`--user-data-dir=<scratch dir>`), on a repository that you can throw away, with real tasks and real
   runs. Use the development seed only for a state that a real run cannot reach, and name it.
2. **Every state that you touched**, with the longest real content: a title of 120 characters, a count of
   four digits, 500 rows.
3. **Both modes**, in Graphite and in one warm theme.
4. **Two windows**: the smallest and a wide one, each with and without a panel.
5. **At a zoom of 125%, beside the closest shipped page.** If the new thing reads larger, heavier or
   wordier, repair it.
6. **Measured.** Run `tools/design-audit.js` on the page and clear what it lists.
7. **With the keys alone.**
8. **With less motion.**
9. **Read each word that you added**, and delete what a sign, a state or a tooltip says (§5).
10. **Somebody else looks.** They get the pictures and the brief below.
11. `npm run check:themes`, `npm run typecheck` and the tests of the change pass.

Report what ran, what was made by hand, and what nobody checked.

> You did not build this. Look at each picture at full size, beside the closest shipped page. List each
> element that is larger or heavier than its neighbors, has words that a sign or a state already says,
> says a fact twice, moves when something near it changes, has a corner that is too round, a doubled edge
> or a missing one, or stands far from what it changes. Name the section of `DESIGN.md` for each.

---

## 16. Something new

A new part, property, token or kind of page needs an answer to each question:

1. Do the parts already do it, with a property that they have? Then use it.
2. Which two places need it? For one place alone, nothing new is made.
3. What does the person learn or do that they could not before?
4. Which tokens does it use? A new one comes from the seeds of the themes, in both modes.
5. What are its states (§6), its smallest width, its longest content and its look with less motion?

The part, its line in `src/renderer/parts/set.json`, its example on the reference page and its use come
in one change. If an answer is missing, ship what exists and report the gap.

---

## Appendix A: what a part paints

For the person who writes a part. A page never needs this table. An empty cell means that the property is
not set.

| Element | Ground | Words | Edge or shadow |
|---|---|---|---|
| Object: a card, a list on a card, a field for a message | `--card`, `--light-card`; pointed at `--card-hover` | `--text` | `--shadow-card` |
| Facts beside the work | `--reference` | `--muted` | |
| What floats | `--overlay`, `--light-card` | `--text` | `--shadow-pop` |
| Dialog | `--dialog` | `--text` | `--shadow-modal` |
| Row | pointed at `--hover`, chosen `--sel`, pressed `--press` | `--text`, or `--muted` where it steps back; its second line `--muted` | |
| Main button | `--primary`, `--primary-hover`, `--primary-press`, `--primary-disabled` | `--on-primary` | |
| Plain button with a ground, a select in a list of settings, the chosen segment | `--control`, `--control-hover` | `--text` | `--shadow-control` |
| Plain button without a ground, a button with a sign | pointed at `--hover` | `--muted`, then `--text` | |
| Button that destroys | `--blocked-bg`, `--blocked-bg-hover` | `--blocked-ink` | |
| Field, a select in a form | `--field`, `--field-hover`, `--field-focus` | `--text`; `--placeholder` | `--field-edge`, `--field-edge-focus`; wrong: `--blocked` |
| Track of segments | `--field` | `--muted` | |
| Checkbox | `--control`; checked `--accent` | `--on-primary` | `--control-edge` |
| Switch | off `--control-edge`, on `--control-on` | | knob `--control-knob`, `--shadow-control` |
| Tab | | `--muted`, chosen `--text` | `--hair` under all, 1px `--text` under the chosen one |
| Badge of a state | the `-bg` of its tone | the `-ink` of its tone | |
| Mark of a state that stands alone | the hue of its tone | | |
| Line of a diff | `--diff-added-bg`, `--diff-removed-bg` | the inks of code | |
| Code and output | `--well` | `--text`, `--syn-*` | |
| Quote | | `--muted` | 2px `--edge-raised` at the left |
| Bone | `--field` | | |
| Chosen words | `--sel` | | |

Work that runs is `--accent-soft`, `--accent` and `--accent-ink`. The other tones are `--waiting`,
`--blocked`, `--verified` and `--idle`.
