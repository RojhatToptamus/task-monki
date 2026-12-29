# Parts

<!-- Written by `npm run write:parts` from `src/renderer/parts`. Do not edit. -->

Everything that a page is made of. `DESIGN.md` §10 says which part a job takes, and `npm run dev:renderer` shows each one with all its states at `/src/dev/parts.html`. A property with `*` is needed. A new part, a new property or a new value is a line here.

## Space

### Window

The app's frame, the same on every platform: the window's top bar with Back, Forward, a task's title row and New task, the rail, and the page beside it, with the app's own dialogs over all of it. What each place offers is its own; the frame is not.

| Property | Value | |
| --- | --- | --- |
| `rootRef` | `Ref<HTMLDivElement>` |  |
| `windowChrome` | `WindowChromePlatform` | The desktop window's chrome: macOS keeps room for its traffic lights. A browser tab has none. |
| `inert *` | `boolean` | A dialog lies over it, so it takes no input. |
| `back *` | `{ shortcut?: string; disabled: boolean; onClick(): void }` |  |
| `forward *` | `{ shortcut?: string; disabled: boolean; onClick(): void }` |  |
| `titlebarSlot` | `Ref<HTMLDivElement>` | Where a page puts what stands in the bar: its `TitleRow`, or the `ListBar` of a page with a list. |
| `computer` | `ReactNode` | Which computer shows, where there is more than one. It stands in the bar on every page. |
| `newTask` | `ReactNode` |  |
| `rail *` | `ReactNode` |  |
| `railFoot` | `ReactNode` | At the foot of the rail. |
| `children *` | `ReactNode` |  |
| `overlays` | `ReactNode` |  |

Also here: `TitleRow`, `RailItem`.

### Page

What fills the window's sheet: its name, its tabs, one bar of tools, what is wrong with it, a list beside it, the content that scrolls, and a foot that stays. `read` keeps the lines of long words short, as in a chat, `form` keeps a name near its control, as in settings, and `work` stops where rows get too wide to follow. Beside a list with a name it has none: its first section says what the person chose there. With a `label` it is a part of another page, such as the preview of a task: its bar is its head, and stands over its tabs. With `titleScrolls` only its tabs stay while a person reads. What `fills` it, as a chat does, scrolls itself.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLElement>` |  |
| `id` | `string` | Of its content, for the switch that changes it. |
| `label` | `string` |  |
| `title` | `ReactNode` |  |
| `titleRef` | `Ref<HTMLHeadingElement>` |  |
| `field` | `ReactNode` | Lies over the title while it is changed. |
| `onRename` | `(() => void) \| undefined` | A second press on the title changes it. |
| `subtitle` | `ReactNode` |  |
| `about` | `ReactNode` | Under its title, what the page is about: where the work stands, a link. |
| `status` | `string \| undefined` |  |
| `actions` | `ReactNode` |  |
| `tabs` | `ReactNode` |  |
| `panel` | `{ id: string; tab: string }` | The ids of its content and of the tab that shows it. |
| `bar` | `ReactNode` |  |
| `notice` | `ReactNode` | What the person must know about the whole page. |
| `side` | `ReactNode` |  |
| `foot` | `ReactNode` |  |
| `width` | `'read' \| 'form' \| 'work' \| 'card' \| 'edge'` | `edge`: what it holds has its own lines, or goes from edge to edge. `card`: one card in the middle, with which something begins. |
| `titleScrolls` | `boolean` | Its title leaves with what is read, and its tabs stay at the top. |
| `headed` | `boolean` | The window's bar has its name, so its first sections are its headings. |
| `fills` | `boolean` | Its content takes the whole of its room, and scrolls in itself. |
| `busy` | `boolean` | Its content is still read. |
| `keeps` | `RefObject<number>` | How far it was scrolled, kept by the one who opens it: it opens there again. |
| `scroller` | `Ref<HTMLDivElement>` | The box that scrolls, for a page that moves in it. What it holds is as high as this box at most. |
| `over` | `ReactNode` | What lies over all of it, such as a panel in a narrow window. |
| `onKeyDown` | `(event: KeyboardEvent) => void` | Keys that count for all of it, such as Escape. |
| `children` | `ReactNode` |  |

Also here: `PageHead`.

### Pane

Another area of the window: its name with the buttons that change it, its content, and a foot that stays. One that `fills` is filled by its content, which scrolls by itself, as a chat does, and without a `title` the page's own bar names it (`label`), or `views` stand in its head: a choice of what it shows. `DockedPane` puts it beside the page, and `FloatingPane` over a page that has no room.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLElement>` |  |
| `title` | `ReactNode` |  |
| `label` | `string` |  |
| `views` | `ReactNode` |  |
| `steps` | `ReactNode` |  |
| `foot` | `ReactNode` |  |
| `fills` | `boolean` |  |
| `onKeyDown` | `(event: KeyboardEvent<HTMLElement>) => void` |  |
| `children *` | `ReactNode` |  |
| `and` | `Pick<HTMLAttributes<HTMLElement>, 'id' \| 'onPaste' \| 'onDragEnter' \| 'onDragOver' \| 'onDragLeave' \| 'onDrop'>` |  |

Also here: `DockedPane`, `FloatingPane`, `PanelHead`, `PaneSlot`.

### SideList

Where a person can go, from edge to edge beside a page: a name, a search or steps, and the places as a `List` of `Row`, in `SideGroup`s where there are kinds of them. With a `foot` the places scroll between it and the head. A list of files is `wide`.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLElement>` |  |
| `label *` | `string` |  |
| `title` | `string` |  |
| `head` | `ReactNode` |  |
| `foot` | `ReactNode` |  |
| `scroller` | `Ref<HTMLDivElement>` | The box that scrolls the places over a foot. |
| `wide` | `boolean` |  |
| `busy` | `boolean \| undefined` | The places are still read. |
| `panel` | `string` | The id of its places, for the switch in its head. |
| `on` | `Pick<HTMLAttributes<HTMLElement>, 'onKeyDown' \| 'onPointerEnter' \| 'onPointerLeave' \| 'onFocus' \| 'onBlur'>` | What the whole list answers to. |
| `children *` | `ReactNode` |  |

Also here: `SideGroup`, `SideLead`, `DockedList`, `FloatingList`, `ListBar`.

### Columns

Things beside each other: equal columns, as many things as fit in rows of one height (`grid`), a few short texts that wrap (`facts`), a story with its facts at its side (`aside`), or two halves with a line that a person moves (`split`, the width of the first). In a narrow place the facts go under the story. `panes` fill their place from edge to edge: the first takes the room, and one at its end has the width of a panel.

| Property | Value | |
| --- | --- | --- |
| `kind` | `'grid' \| 'facts' \| 'aside' \| 'panes' \| Split` |  |
| `children *` | `ReactNode` |  |

Also here: `Stage`, `StageLine`, `Only`.

### Stack

One thing under the other. The gap says how they belong together. With `list` a screen reader hears how many there are.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLFormElement>` | Of a form. |
| `gap` | `'lines' \| 'items' \| 'blocks' \| 'sections'` |  |
| `fills` | `boolean` | It is as high as its place, and its last thing takes what the others leave. |
| `list` | `boolean` |  |
| `label` | `string` |  |
| `onSubmit` | `() => void` | It is a form: Enter in one of its fields sends it. |
| `onKeyDown` | `(event: KeyboardEvent) => void` | Keys that count for all of it, such as Escape. |
| `onFocus` | `(event: FocusEvent) => void` |  |
| `onBlur` | `(event: FocusEvent) => void` |  |
| `children *` | `ReactNode` |  |

### Line

Things side by side, and at the end of the line what belongs there. With `wraps` they go on in the next line, and with `list` a screen reader hears how many there are. Words that may be cut (`Text` with `lines`) give way to the others.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLElement>` |  |
| `tools` | `boolean` | The tools of what stands under them: as in a bar, a plain step has no ground. |
| `fills` | `boolean` | Its fields share the room that its other controls leave. |
| `wraps` | `boolean` |  |
| `end` | `ReactNode` |  |
| `list` | `boolean` |  |
| `live` | `boolean` | Its words change by themselves, and a screen reader reads them out. |
| `label` | `string` |  |
| `onSubmit` | `() => void` | It is a form: Enter in its field sends it. |
| `children` | `ReactNode` |  |

Also here: `FactLine`.

### Thread

What was said, from the first words to the newest, in one column that scrolls, and at its foot what waits, what is asked and the field. Out of sight of its end it offers the way back. One that `starts` has nothing said yet: its foot stands in the middle.

| Property | Value | |
| --- | --- | --- |
| `label` | `string` |  |
| `scroller` | `Ref<HTMLDivElement>` | The box that scrolls, and the column in it. |
| `column` | `Ref<HTMLDivElement>` |  |
| `atEnd` | `boolean` |  |
| `starts` | `boolean` |  |
| `low` | `boolean` | A short talk stands at the field, and the room over it is the past. |
| `asks` | `boolean` | A step in the foot waits for the person, so sending is not the main one. |
| `over` | `ReactNode` | Over its top, such as the search in it. |
| `foot` | `ReactNode` |  |
| `under` | `ReactNode` | What is said under the field, on the edge of its words. The field stands at one place with it and without. |
| `inert` | `boolean` | It only stands in for one that is still read. |
| `onToEnd` | `() => void` |  |
| `onKeyDown` | `(event: KeyboardEvent) => void` |  |
| `children` | `ReactNode` |  |

Also here: `ThreadBlock`, `Turn`, `TurnEnd`, `LiveLines`.

## Words

### Text

Words on a page, by what they are: `read` at length, `body`, the `name` of a thing, a `note` about it, `code`, or the `figure` that a page is about. The titles belong to Page, Card, Section and Dialog.

| Property | Value | |
| --- | --- | --- |
| `role` | `'read' \| 'body' \| 'name' \| 'note' \| 'code' \| 'figure'` |  |
| `tone` | `'soft' \| 'quiet' \| 'waiting' \| 'failed' \| 'done' \| 'info'` |  |
| `strong` | `boolean` | It leads the words beside it. |
| `struck` | `boolean` | It counts no more. |
| `block` | `boolean` | A paragraph of its own. |
| `lines` | `number` | The most lines that show. |
| `live` | `boolean \| 'now' \| undefined` | It changes by itself, and a screen reader reads it out, or `now` breaks in with it. |
| `title` | `string \| undefined` |  |
| `id` | `string` |  |
| `children *` | `ReactNode` |  |

Also here: `Spoken`, `Time`.

### Link

Words that lead somewhere, in a line of text: `href` out of the app, `onPress` to a place in it, or to more of the same (`opens`). A `word` of a sentence is one that the person can change there.

| Property | Value | |
| --- | --- | --- |
| `children *` | `ReactNode` |  |
| `href *` | `string` |  |
| `or onPress *` | `() => void` |  |
| `or opens` | `boolean` |  |
| `or controls` | `string` |  |
| `or disabled` | `boolean \| undefined` |  |
| `or word` | `boolean` |  |

Also here: `Ended`, `Term`.

### LongText

A long text that opens in place. A text that fits has no step under it. `lines`: the most that show before.

| Property | Value | |
| --- | --- | --- |
| `lines` | `number` |  |
| `children *` | `ReactNode` |  |

### Quote

Somebody's words, repeated, under the name of who said them, so they never read as the app's own. `lines`: the most that show, and with `opens` a press on them shows the rest.

| Property | Value | |
| --- | --- | --- |
| `from` | `ReactNode` |  |
| `lines` | `number` |  |
| `opens` | `boolean` |  |
| `children *` | `ReactNode` |  |

### Prose

Words in markdown, as an agent writes them, as large as their place reads. They are read again only when they change, because a thread draws them for every message. `unfinished`: their end is still written or never came, so it is shown as it will read.

| Property | Value | |
| --- | --- | --- |
| `text *` | `string` |  |
| `unfinished` | `boolean` |  |
| `references` | `readonly ProseReference[]` |  |

### Code

What a program wrote. A long one scrolls inside it: `from="end"` opens at its end, where the end matters, and `fixed` keeps its height while it is read. With `whole` it is part of what a person reads: it shows to its end, and a wide line scrolls. Code to take along has a button that `copies` it.

| Property | Value | |
| --- | --- | --- |
| `id` | `string` |  |
| `label` | `string` |  |
| `from` | `'start' \| 'end'` |  |
| `fixed` | `boolean` |  |
| `whole` | `boolean` |  |
| `copies` | `string` |  |
| `busy` | `boolean` |  |
| `children *` | `ReactNode` |  |

Also here: `SyntaxCode`, `Log`.

### Diff

The changed lines of one file under its name, the same in a chat and in a review. What is said about the lines stands under them as a band. With `onOpen` its name opens and closes them. Where its place has named the file it has a `label` in place of the `path`.

| Property | Value | |
| --- | --- | --- |
| `path` | `string` |  |
| `label` | `string` |  |
| `additions` | `number` |  |
| `deletions` | `number` |  |
| `steps` | `ReactNode` |  |
| `open` | `boolean` |  |
| `onOpen` | `(press: HTMLElement) => void` |  |
| `lines *` | `Line[]` |  |
| `children` | `ReactNode` |  |

Also here: `DiffLines`, `DiffStat`, `DiffFiles`, `DiffFile`, `DiffBlock`, `DiffLine`, `DiffGap`, `DiffBand`, `DiffSaid`, `DiffSuggestion`.

### Frame

Another page inside this one, at the width of a device, or the whole window drawn small (`window`). `note`: what it says while it has no page to show, where the page would begin.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `device *` | `'desktop' \| 'tablet' \| 'phone' \| 'window'` |  |
| `note` | `ReactNode` |  |
| `children` | `ReactNode` |  |

Also here: `FrameView`, `FramePage`, `PageShots`.

## Controls

### Button

A step in words. A surface has one `main` step. The place decides how high it is and whether a plain one has a ground. `held` says why it waits: it keeps the focus and its place for the keyboard, and does nothing. `disabled` is for the moment in which another step runs, and `state` with its `busy` words for its own.

| Property | Value | |
| --- | --- | --- |
| `look` | `'main' \| 'plain' \| 'danger'` |  |
| `icon` | `IconName` |  |
| `label` | `string \| undefined` | Its name for a screen reader, where its words alone do not say what they are about. |
| `others` | `readonly string[]` | What else it says while it stands, such as with another choice beside it: it keeps the width of the widest. |
| `shortcut` | `string` | The keys that do the same, in its tooltip. |
| `state` | `ActionState \| undefined` |  |
| `busy` | `string \| undefined` |  |
| `held` | `string \| undefined` |  |
| `disabled` | `boolean \| undefined` |  |
| `pressed` | `boolean` | It turns something on that stays on. |
| `opens` | `boolean` |  |
| `controls` | `string` |  |
| `href` | `string` | It opens a place out of the app. |
| `submits` | `boolean` | It sends its form. |
| `describedBy` | `string \| undefined` | The id of what it is about, where its words do not say it. |
| `ref` | `Ref<HTMLElement>` |  |
| `onPress` | `(event: MouseEvent<HTMLButtonElement>) => void` |  |
| `children *` | `string` |  |

### IconButton

A step as a sign. Its label is its tooltip, so no sign stands without words. `pressed` is for something that stays on, `held` says why it waits, and `disabled` is for the moment in which another step runs. The place decides its size.

| Property | Value | |
| --- | --- | --- |
| `icon` | `IconName` | One that copies has its own. |
| `label *` | `string` |  |
| `shortcut` | `string` |  |
| `href` | `string` | It opens a place out of the app. |
| `copies` | `string \| (() => string \| Promise<string>)` | It copies this, and says so on itself. A function reads it at the press. |
| `onFail` | `() => void` |  |
| `pressed` | `boolean` |  |
| `opens` | `boolean` |  |
| `controls` | `string` |  |
| `held` | `string \| undefined` |  |
| `busy` | `boolean` |  |
| `disabled` | `boolean \| undefined` |  |
| `ref` | `Ref<HTMLButtonElement>` |  |
| `onPress` | `(event: MouseEvent<HTMLButtonElement>) => void` |  |

### Field

The name of a control in a form, its help, and in place of the help why its value cannot be taken. `end`: a step at the end of the name. As a `group` it names several controls that belong together.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `end` | `ReactNode` |  |
| `help` | `ReactNode` |  |
| `error` | `string \| undefined` |  |
| `group` | `boolean` |  |
| `children` | `ReactNode` |  |

Also here: `FieldError`.

### TextField

Takes words: one line, or as many as are written, from `lines` on. `code` is for paths and names, which are set in the code face. In a `Field` it takes its name, its help and its error from there, and elsewhere its name from `label`.

| Property | Value | |
| --- | --- | --- |
| `label` | `string` |  |
| `value` | `string` | Without it the field keeps its words itself, as for a secret, which never enters the state of the app. |
| `onChange` | `(value: string) => void` |  |
| `lines` | `number` |  |
| `code` | `boolean` |  |
| `reads` | `boolean` | Its words are as large as what a person reads at length. |
| `type` | `'text' \| 'password' \| 'email' \| 'url' \| 'number'` |  |
| `placeholder` | `string \| undefined` |  |
| `disabled` | `boolean \| undefined` |  |
| `starts` | `boolean \| undefined` | It has the focus as it shows. |
| `invalid` | `boolean` | What it holds cannot be taken, where no `Field` says so. |
| `describedBy` | `string \| undefined` |  |
| `ref` | `Ref<HTMLElement>` |  |
| `and` | `Pick<InputHTMLAttributes<Element> & TextareaHTMLAttributes<Element>, 'aria-activedescendant' \| 'aria-autocomplete' \| 'aria-controls' \| 'aria-expanded' \| 'autoComplete' \| 'defaultValue' \| 'id' \| 'inputMode' \| 'max' \| 'maxLength' \| 'min' \| 'minLength' \| 'name' \| 'onBlur' \| 'onFocus' \| 'onKeyDown' \| 'onPaste' \| 'pattern' \| 'readOnly' \| 'onSelect' \| 'required' \| 'role' \| 'spellCheck' \| 'step'>` |  |

### SearchField

The one search field of a page: a quiet field without a rim. Its placeholder names what it searches. Escape clears it first and then leaves it.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `value *` | `string` |  |
| `onChange *` | `(value: string) => void` |  |
| `disabled` | `boolean` |  |
| `starts` | `boolean` | It starts with the focus, where searching is why the surface opened. |
| `onKeyDown` | `(event: React.KeyboardEvent<HTMLInputElement>) => void` |  |

### Select

The one select: a field that shows its value and opens the list of choices. Beside a label in a row it is as wide as its widest option, so a choice moves nothing. In a form it fills the field.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `value *` | `T \| ''` |  |
| `options *` | `readonly SelectOption<T>[]` |  |
| `onChange` | `(value: T) => void` |  |
| `placeholder` | `string` |  |
| `disabled` | `boolean` |  |
| `fills` | `true` | It takes the width of its place, as a field of a form does. |
| `showsNote` | `true` | The closed control says the option's note too, such as where a folder is. |
| `finds` | `true` | Its options can be any number, such as the branches of a repository, so a long list gets a search. |
| `step` | `{ label: string; onPress(): void }` | A step under the options, such as making a new one. |
| `id` | `string` |  |
| `describedBy` | `string` |  |
| `invalid` | `boolean` |  |
| `buttonRef` | `Ref<HTMLButtonElement>` |  |

Also here: `SelectList`.

### Menu

The one menu of steps, on Radix: a button and what it opens. With `trigger` the button shows its value (`chip` among tools, `field` in a form, `word` in a sentence) or is a step in words (`step`), and without it a sign. A menu of choices that a person searches is a `Picker`.

| Property | Value | |
| --- | --- | --- |
| `className` | `string` | Places the button in its row; its look is `look`. |
| `look` | `'chip' \| 'field' \| 'step' \| 'word'` |  |
| `selection` | `'single' \| 'multiple'` |  |
| `choices` | `string` | With a single selection beside other items, the choices' name ("Access"). |
| `align` | `'start' \| 'end'` |  |
| `side` | `'top' \| 'bottom'` | Preferred side; Radix flips it when the window has no room. |
| `wide` | `boolean` | The wider menu, for names of any length. |
| `disabled` | `boolean \| undefined` |  |
| `label *` | `string` |  |
| `tooltip` | `string` | Names a sign; a button that shows its value or its words needs none. |
| `trigger` | `ReactNode` | The value or the words of the button. |
| `icon` | `IconName` | The sign, where the button has no words, or before the words of a step. |
| `items *` | `MenuItem[]` |  |
| `note` | `string` | One quiet line under the items that explains a limit shared by several of them, or an error. |
| `open` | `boolean` |  |
| `closeOnSelect` | `boolean` |  |
| `onOpenChange` | `(open: boolean) => void` |  |

Also here: `StillChip`, `ContextMenu`.

### Checkbox

Marks a thing, or a part of a form that is sent as a whole. A note under its words explains it. With `among` it is one of several under that name, of which one is marked.

| Property | Value | |
| --- | --- | --- |
| `label *` | `ReactNode` |  |
| `note` | `ReactNode` |  |
| `among` | `string` |  |
| `checked *` | `boolean` |  |
| `disabled` | `boolean \| undefined` |  |
| `onChange *` | `(checked: boolean) => void` |  |

Also here: `Checkboxes`, `CheckSign`.

### Switch

The one switch: applied on change, and disabled with its reason tied by `describedBy`.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `checked *` | `boolean` |  |
| `disabled` | `boolean` |  |
| `describedBy` | `string` |  |
| `onChange *` | `(checked: boolean) => void` |  |

### Segmented

One of a few, all in view: a value, or with `panel` which view that panel shows. It is one stop for Tab, and the arrow keys, Home and End choose. `fills` gives each an equal share of its column.

| Property | Value | |
| --- | --- | --- |
| `label` | `string` | Its name, where no `Field` gives it. |
| `labelledBy` | `string` |  |
| `value *` | `T \| undefined` |  |
| `options *` | `readonly Segment<NoInfer<T>>[]` |  |
| `panel` | `string` | The id of the panel whose view it changes. |
| `onChange *` | `(value: NoInfer<T>) => void` |  |
| `fills` | `boolean` |  |
| `disabled` | `boolean \| undefined` |  |
| `held` | `string \| undefined` | Why none can be chosen now. |
| `shortcut` | `string` | The key that goes to the next one from anywhere on the page. |

### Swatches

One color of a few, all in view as their marks. A tooltip says what each is.

| Property | Value | |
| --- | --- | --- |
| `label` | `string` | Its name, where no `Field` gives it. |
| `value *` | `Board['color']` |  |
| `options *` | `readonly { value: Board['color']; label: string }[]` |  |
| `disabled` | `boolean \| undefined` |  |
| `onChange *` | `(value: Board['color']) => void` |  |

### Tabs

The parts of one page as words on a line. The chosen one takes the line under it.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `value *` | `T \| undefined` |  |
| `options *` | `readonly TabOption<NoInfer<T>>[]` |  |
| `onChange *` | `(value: NoInfer<T>) => void` |  |

Also here: `TabPanel`.

### Composer

Where a person writes to an agent: the files, the words in a `TextField`, and one row of tools with its button at the end. On a page it is an object, and in a form a field. `over` is what the word at the caret brings up, and `note` or `error` stands under the tools.

| Property | Value | |
| --- | --- | --- |
| `message` | `boolean` | It is a message field of its own, so its menus stand clear of all of it. |
| `line` | `boolean` | Nothing is written and nothing waits: its button stands beside the words, on one line. |
| `over` | `ReactNode` |  |
| `top` | `ReactNode` | What the words are about, and files that are kept already. |
| `note` | `ReactNode` | Why nothing can be sent now. |
| `error` | `ReactNode` | Why the words did not go. |
| `errorId` | `string` |  |
| `attachments` | `ComposerFiles` | The composer's files; a composer that takes none (a request to the driver) leaves it out. |
| `canAdd` | `boolean` | False shows the files, to be removed, with no way to add more. |
| `children *` | `ReactNode` |  |
| `attachmentLabel` | `string` |  |
| `addButtonLabel` | `string` | The add control's name, in its tooltip and accessible label. |
| `onAddButtonClick` | `() => void` |  |
| `onPreviewOpenChange` | `(open: boolean) => void` |  |
| `hint` | `ReactNode` | One line of state beside the action, only when it changes what sending does. |
| `toolbarStart` | `ReactNode` | Controls after the add button, such as the model and access chips. |
| `toolbarAction` | `ReactNode` |  |
| `className` | `string` |  |
| `compact` | `boolean` |  |
| `removeDisabled` | `boolean` |  |
| `bindDropTarget` | `boolean` |  |

Also here: `ComposerStack`, `SendControl`.

### Attachment

One file as a tile: its sign, its name and one fact of it, or the picture itself. A press opens it. This one is of a message that is being written, and `StoredAttachment` is one that its host keeps.

| Property | Value | |
| --- | --- | --- |
| `item *` | `AttachmentComposerItem` |  |
| `disabled *` | `boolean` |  |
| `onRemove *` | `() => void` |  |
| `onPreviewOpenChange` | `(open: boolean) => void` |  |

Also here: `Attachments`, `AddFiles`, `StoredAttachment`.

## States

### Icon

One icon of the app's own set. Its name and its size decide how it looks, its row gives the ink. Beside words it is decoration; `label` says it where it stands for a word. With a `tone` it stands on a tint of it, before a thing that waits for the person. A `mark` gives the ink of a state to the part of the sign that says something.

| Property | Value | |
| --- | --- | --- |
| `name *` | `IconName` |  |
| `size` | `12 \| 13 \| 16 \| 18` |  |
| `className` | `string` |  |
| `label` | `string` |  |
| `tone` | `'quiet' \| 'waiting' \| 'failed'` |  |
| `mark` | `'done' \| 'failed'` |  |

### Avatar

Who wrote something, beside their name: their initials on the avatar fallback plane, or a person when the account is not known. The name beside it is what assistive technology reads.

| Property | Value | |
| --- | --- | --- |
| `name *` | `string \| undefined` |  |

### Mark

One of four marks: the `agent` in the list of agents, the agent at `work` (with the words that carry its light), the dot of a saved view in its `color`, and the dot of a theme in its `accent`.

| Property | Value | |
| --- | --- | --- |
| `agent *` | `AgentId` |  |
| `or work *` | `WorkingMarkState` |  |
| `or words` | `RefObject<HTMLElement \| null>` |  |
| `or color *` | `Board['color']` |  |
| `or accent *` | `string` |  |

### Character

A bot in person, on the edge of what stands under it, or in a row of a list. `running`: how many of its agents work, a drop for each. A page has one that is `live`, and it moves only as its state, its drops or its person do something.

| Property | Value | |
| --- | --- | --- |
| `kind *` | `CharacterKind` |  |
| `body *` | `number` | The width of its body, in px. |
| `state *` | `Presence` |  |
| `running` | `number` |  |
| `live` | `boolean` |  |
| `sits` | `boolean` | It stands on the edge of what is under it (`Perch`). |
| `handle` | `Ref<CharacterHandle>` |  |

Also here: `Sits`, `CharacterChoice`.

### Meter

How much of something is there, from 0 to 100, as a bar. The words beside it say the number.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `percent *` | `number` |  |

### Trend

A number over time as one line, with its target as dots. The first reading is a dot. A point on it is what moved the number, and leads there. In a row of a list it is a small line without points. A new value draws its piece, and nothing else in it moves.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` | The numbers in words, for a screen reader. |
| `values *` | `readonly TrendValue[]` | The oldest first. |
| `target` | `number \| undefined` |  |
| `points` | `readonly TrendPoint[]` |  |

### State

The state of a thing: one word in its tone, with its sign where it needs a person. On a card that opens, in a table and in a bar the place gives it a ground.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLElement>` |  |
| `id` | `string` |  |
| `tone` | `'soft' \| 'quiet' \| 'waiting' \| 'failed' \| 'done' \| 'info'` |  |
| `sign` | `boolean` |  |
| `moving` | `boolean \| undefined` | It says what happens now, and a light runs through it. |
| `live` | `boolean` | It changes by itself, and a screen reader reads it out. It can take the focus of a step that is gone. |
| `title` | `string \| undefined` |  |
| `children *` | `ReactNode` |  |

Also here: `StatusGlyph`, `Stages`.

### Notice

What went wrong, or what the person must know now, where it matters: one sentence, and at most one step at its end. It stands in its container's own gap. `page` is a page's own, on its text edge; `edge` runs from edge to edge under a bar. Nothing to say draws nothing.

| Property | Value | |
| --- | --- | --- |
| `tone` | `'blocked' \| 'waiting'` |  |
| `place` | `'page' \| 'edge'` |  |
| `action` | `ReactNode` | The one step that resolves it. |
| `detail` | `string \| undefined` | The words behind it, for the person who wants them. |
| `id` | `string` |  |
| `children *` | `ReactNode` |  |

Also here: `ErrorDetail`, `ActionError`.

### Empty

What a place says that holds nothing: one quiet fact where its first row would stand, as high as that row and on its text edge, and at most the one step that fills it. `sm` stands in a rail, a menu or a small list.

| Property | Value | |
| --- | --- | --- |
| `size` | `'sm'` |  |
| `live` | `boolean` | It says what the place waits for, and a screen reader reads it out. |
| `action` | `ReactNode` |  |
| `children *` | `ReactNode` |  |

### Skeleton

A region read for the first time: its own layout from the first frame, so it has its size and what is known stands for real, with bones where its content goes. The bones, and anything else that only stands in (`.p-wait`), show once the read has lasted `--motion-wait`, when one polite "Loading" is said. The region sets `aria-busy` and hides the bones' parts.

| Property | Value | |
| --- | --- | --- |
| `open` | `boolean` | How far it goes is not known: nothing is drawn around it, and what stands under it in its column comes with it. |
| `children` | `ReactNode` |  |

Also here: `Bone`, `RowsSkeleton`, `CodeSkeleton`, `SameSize`.

## Things

### Card

A raised object: what a person acts on, or sets something in. Its steps stand under its text, the main one first, on the side that its place gives. With `onOpen` it opens as a whole: over its title stands where it belongs and its state, and its menu shows with the pointer or the focus. A card that holds only a list or a table is that list. One that `waits` asks the person something: its title says what, beside the mark of what waits. In a low window what stands between its title and its steps scrolls, so both stay in view.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLElement>` |  |
| `id` | `string` |  |
| `title` | `ReactNode` |  |
| `titleRef` | `Ref<HTMLHeadingElement>` | Its title takes the focus where nothing else in it does. |
| `field` | `ReactNode` | Lies over the title while it is changed, so the card keeps its size. |
| `urgent` | `boolean` | It says at once that something failed. |
| `waits` | `boolean` | It waits for an answer. |
| `sat` | `boolean` | Who asks sits on it, and stands for the mark. |
| `live` | `boolean` | A screen reader says it as it comes. |
| `place` | `ReactNode` | Where it belongs, in quiet words over its title. |
| `state` | `ReactNode` | Its state, or the choice of what it shows, at the end of that line. |
| `menu` | `ReactNode` | Its other steps, behind one sign at the end of its title. |
| `note` | `ReactNode` |  |
| `steps` | `ReactNode` |  |
| `label` | `string` | Its name, where the title is not. |
| `reading` | `boolean` | It is still read: its first lines stand where they will be, and its ground comes with them. |
| `pressRef` | `Ref<HTMLButtonElement>` |  |
| `press` | `Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'tabIndex' \| 'onFocus' \| 'onKeyDown'> & Readonly<Record<`data-${string}`, string>>` | What its press does among others of its kind, as on a board, and the marks by which its page finds it. |
| `onOpen` | `(press: HTMLElement) => void` |  |
| `children` | `ReactNode` |  |

### Group

Reference beside the work, on a quiet ground without an edge: a name, a step at the end of its line, and the content. In a dialog, whose title says what it is, it has no name of its own.

| Property | Value | |
| --- | --- | --- |
| `title` | `ReactNode` |  |
| `label` | `string` |  |
| `steps` | `ReactNode` |  |
| `children *` | `ReactNode` |  |

### Section

The story and a form, on the page itself: a quiet name, a step at the end of its line, and the content. A section in a section has its heading one level lower. Beside a list with a name, the first one is what the person chose there.

| Property | Value | |
| --- | --- | --- |
| `title` | `ReactNode` |  |
| `count` | `number \| undefined` |  |
| `steps` | `ReactNode` |  |
| `label` | `string` |  |
| `children *` | `ReactNode` |  |

Also here: `SectionHead`.

### List

Rows of one kind. Where it stands decides how high they are and what parts them. `ordered` where the order says something.

| Property | Value | |
| --- | --- | --- |
| `id` | `string` | For the step that opens it. |
| `label` | `string` |  |
| `ordered` | `boolean` |  |
| `reads` | `boolean` | Its rows are sentences that a person reads: as large as reading text, with no line between them. |
| `asks` | `boolean` | Each row asks the person for an answer: in a narrow place the answers stand under the words, which stay whole. |
| `children *` | `ReactNode` |  |

### Row

One thing of a list: a sign, its name, a line under it, and at its end a state, a time or controls. It opens a place (`onPress`, `href`), or with `opens` what stands under it, and then it ends in a chevron that turns. The whole line is its press, and its steps stand on it. Its name is one line, and `whole` where a person has to read all of it.

| Property | Value | |
| --- | --- | --- |
| `ref` | `Ref<HTMLLIElement>` |  |
| `lead` | `ReactNode` |  |
| `flag` | `ReactNode` | Of all rows this one is for the person: a sign in the margin before its name, which moves nothing, and its words lead the others. |
| `name *` | `ReactNode` |  |
| `code` | `boolean` | The name is a path or a branch. |
| `whole` | `boolean` | Its name goes on in the next line. |
| `tip` | `string \| undefined` | The whole name, where it is cut. |
| `note` | `ReactNode` |  |
| `end` | `ReactNode` | What is read at its end. A long state gives way to the name, and a path to what stands there. |
| `steps` | `ReactNode` | What is pressed at its end, beside the row's own press. |
| `label` | `string` |  |
| `current` | `boolean` |  |
| `chosen` | `boolean` | It is one of several that a step is for. |
| `lifted` | `boolean` | The pointer holds it, to move it in its list. |
| `arrives` | `boolean` | It just came into the list, and for a moment it has the ground of a chosen one. |
| `strong` | `boolean` | Its line under the name is for the person, and has the ink. |
| `inner` | `boolean` | It belongs to the one above it. |
| `disabled` | `boolean` |  |
| `opens` | `boolean` |  |
| `href` | `string` |  |
| `group` | `string` | What it holds belongs together, under this name. |
| `and` | `Readonly<Record<`data-${string}`, string>>` | Marks of its press, by which its page finds it. |
| `press` | `Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'tabIndex' \| 'autoFocus' \| 'onDoubleClick' \| 'onPointerDown' \| 'aria-current'>` | What its press does besides, in a list that is worked with. |
| `on` | `Pick<HTMLAttributes<HTMLElement>, 'onPointerEnter' \| 'onPointerLeave' \| 'onFocus' \| 'onBlur' \| 'onContextMenu'>` | What the whole row answers to. |
| `field` | `ReactNode` | Stands in its place while its name is changed. |
| `fieldEnd` | `ReactNode` | The step that takes what is in that field. |
| `onPress` | `(press: HTMLElement, event: MouseEvent<HTMLButtonElement>) => void` |  |
| `children` | `ReactNode` |  |

### Table

Things compared in columns: the first takes the room that the others leave. A state in it has a ground. A menu at the end of a row shows with the pointer or the focus.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string` |  |
| `columns *` | `readonly TableColumn[]` |  |
| `rows *` | `readonly TableRow[]` |  |

### Facts

A list of facts to read: their names in one column, their values in the next. A value is cut at the end, or with `wraps` goes on in the next line.

| Property | Value | |
| --- | --- | --- |
| `wraps` | `boolean` |  |
| `children *` | `ReactNode` |  |

Also here: `Fact`.

### Disclosure

A line that opens what stands under it: the chevron before its words, and after them a count or a state. `open` is how it begins; from then on it is the person's, or its page's with `onToggle`. A row that opens as a whole is a `Row` with `opens`.

| Property | Value | |
| --- | --- | --- |
| `label *` | `ReactNode` |  |
| `end` | `ReactNode` |  |
| `open` | `boolean` |  |
| `onOpen` | `() => void` |  |
| `onToggle` | `(open: boolean) => void` |  |
| `children *` | `ReactNode` |  |

Also here: `DisclosureChevron`, `Fold`, `OpenLine`, `Opened`, `StoryLine`, `StorySteps`.

### Bubble

A person's words in a chat, at the right. `from` names who wrote them, where more than one person writes. Its files stand over it, and under it what is still to say of its way (`state`) with the `steps` for that and the own words of what failed (`detail`), or what can be done with it. What the words quote stands as a quote.

| Property | Value | |
| --- | --- | --- |
| `id` | `string` | The message, by which its page finds it. |
| `from` | `ReactNode` |  |
| `files` | `ReactNode` |  |
| `state` | `ReactNode` |  |
| `detail` | `string \| undefined` | The words of the program that failed, for the person who wants them. |
| `failed` | `boolean` | It never arrived, and a screen reader says so at once. |
| `steps` | `ReactNode` |  |
| `acts` | `ReactNode` | What can be done with it, which shows with the pointer or the focus. Its line stands from the first moment, also with nothing in it (`null`). |
| `reading` | `boolean` | Its words are still read: they stand where they will be, and their ground comes with them. |
| `children` | `ReactNode` |  |

Also here: `PersonWords`.

## Over the page

### Dialog

A dialog: its title, what it asks for, and its steps, the one that closes it first. The body scrolls between the others.

| Property | Value | |
| --- | --- | --- |
| `and` | `Omit<HTMLAttributes<HTMLElement>, 'title' \| 'onSubmit'>` |  |
| `title *` | `string` |  |
| `width` | `'question' \| 'form' \| 'file' \| 'find'` |  |
| `top` | `boolean` | Stands near the top, so what changes its height moves nothing above it. |
| `expanded` | `boolean` | As high as the window lets it, for a long text: what takes that text takes the room. |
| `busy` | `boolean` | Its step runs: nothing closes it. |
| `onClose *` | `() => void` |  |
| `onEscape` | `() => void` | What Escape does where it is not closing. |
| `onOpenChange` | `((open: boolean) => void) \| undefined` |  |
| `panelRef` | `RefObject<HTMLElement \| null>` |  |
| `initialFocusRef` | `RefObject<HTMLElement \| null>` |  |
| `fallbackReturnFocusRef` | `RefObject<HTMLElement \| null> \| undefined` | Where the focus goes when the control that opened it is gone. |
| `returnFocus` | `HTMLElement \| null \| undefined` |  |
| `shouldReturnFocus` | `() => boolean` |  |
| `onSubmit` | `() => void` |  |
| `views` | `ReactNode` | A choice of what it asks for, in place of its title. The title is its name then. |
| `steps` | `ReactNode` | What changes the dialog itself, at the end of its head. |
| `detail` | `ReactNode` | What the title alone does not say. |
| `step` | `Pick<Action, 'running' \| 'error'>` | The step it runs: while it runs nothing closes the dialog, and why it did not go stands last in the body. |
| `action` | `ReactNode` | Its step's button, filled, at the end of the foot. |
| `cancels` | `boolean` | The button that closes it also ends the step that runs, and nothing else does. |
| `close` | `string \| null` | The button that closes it. With none the head has a close button. |
| `closeRef` | `RefObject<HTMLButtonElement \| null>` |  |
| `aside` | `ReactNode` | Another step, at the start of the foot, such as Delete. |

Also here: `DialogFrame`, `DialogFoot`, `ConfirmDialog`.

### Float

A surface over the page that the page does not wait for: at its `top` a search, over its `foot` a request that is written, under the window's `bar` what a step there opens, and at the `end` of a thread the way back to it, which is there while it is `shown`. One that belongs to `words` that a person selected stands beside them, at its `place`, and takes neither the selection nor the focus. With `onClose` it has a head with its `title`, and it goes with Escape or a press beside it. It grows from its `opener`, which has the keys again when it closes.

| Property | Value | |
| --- | --- | --- |
| `id` | `string` |  |
| `label *` | `string` |  |
| `at *` | `'top' \| 'foot' \| 'bar' \| 'end' \| 'words'` |  |
| `place` | `{ left: number; top: number }` | Where it stands in its page, for `words`. |
| `title` | `string` |  |
| `opener` | `RefObject<HTMLElement \| null>` |  |
| `shown` | `boolean` |  |
| `onClose` | `() => void` |  |
| `onKeyDown` | `(event: ReactKeyboardEvent) => void` |  |
| `children *` | `ReactNode` |  |

### Tooltip

The name of a sign and its key, or why a step waits. The first one waits half a second, and moving to a neighbor shows the next at once.

| Property | Value | |
| --- | --- | --- |
| `label *` | `string \| undefined` | Without words it shows nothing and keeps the control, and its focus, where it is: a held step says only why it waits. |
| `shortcut` | `string` |  |
| `side` | `'top' \| 'right' \| 'bottom' \| 'left'` |  |
| `children *` | `ReactElement` |  |

Also here: `TooltipProvider`.

### Toast

What happened somewhere else, in one sentence, with at most one step. It stands while the pointer or the focus is on it.

| Property | Value | |
| --- | --- | --- |
| `notification *` | `AppNotification` |  |
| `onAction *` | `(id: string) => void` |  |
| `onHold *` | `(id: string, held: boolean) => void` |  |

Also here: `Toasts`.
