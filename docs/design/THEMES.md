# Theme authoring

How Task Monki's themes are authored and derived, and the floors every token is
held to. Read this only to change a theme or add a token; building UI needs
`DESIGN.md` and the tokens, never these internals.

## A theme is six seeds

There are four themes: Graphite (the default), Umber, Nocturne and Blueprint.
Each is six values per mode: `surface`, `ink`, `accent`, `added`, `removed` and
`skill`. Every other token is **derived** from them, by the same rules in every
theme. Consequences:

- A theme differs from another in hue and colour, never in structure. If a theme
  needs a rule of its own to look right, the derivation is wrong.
- A new token is a function of the seeds, or it belongs to the invariants
  (`DESIGN.md` §8 and §9).
- Exactly two quantities differ per theme: the seeds, and any value solved
  against a stated floor (the inks, the lines, the focus halo).
- **One hue and one amount of colour for all planes.** A rule moves lightness,
  never colour. A plane that gains colour as it gets lighter looks tinted beside
  the others, and two small tints side by side look dirty.
- A new theme must be clearly different from the others on the board and in
  Settings, in both modes. A theme that a person cannot name from a picture is
  not added.

## Heights

A person tells four heights apart: the window, the sheet, an object that rests on
the sheet, and what floats. All are measured in **CIE L***, the scale of
perceived lightness, because a mix fraction means nothing near black.

| Plane | Dark, L* above the seed | Light, L* |
|---|---|---|
| `--ground`, the window | 0 | 95 |
| `--well`, code and output | 0.7 | 95 |
| `--panel`, a side list or a recess | 1.1 | 95 |
| `--surface`, the sheet | 2.9 | 97.6 |
| `--reference`, facts beside the work | 4.8 | 95 |
| `--card`, an object | 6.7 | 100 |
| `--overlay`, what floats | 9.6 | 100 |

- In light mode an object is white, and the window, a side list, a recess and code
  share one quiet tone. A third grey between two others reads as dirt.
- Reference has no edge and no shadow, so nobody takes it for an object. In dark mode it stands
  half way between the sheet and an object. In light mode there is no room between them, and it
  takes the quiet tone. Code in it stands on the sheet's tone, or it would not show.
- In dark mode the seed is the darkest plane, and a higher thing is lighter.
- Window, sheet and object are at least 2 L* apart, and reference is at least 1.5 from the sheet and
  from an object. The build fails when they are not.

## What lies over its host

A field, a control in dark mode, a pointed row, a pressed one and a chosen one are
**the theme's ink at an alpha over the plane they stand on**: light in dark mode,
shade in light mode (`ALPHA` in `tools/theme-derivation.mjs`). So a chosen row
differs from the sheet, a card and a menu alike, and is never a hole in a lighter
plane. A field is at least 2.5 L* from its host.

These tokens are not opaque. Never use one to cover other content; a sticky head
takes the plane it stands on.

## Elevation

**A height is one whole token.** `--shadow-card`, `--shadow-control`,
`--shadow-pop` and `--shadow-modal` each hold the edge, the light and the shadow
of their height (`ELEVATION`). A component sets `box-shadow` to one token and adds
no rim of its own.

- **Dark mode shows a height with light.** The top edge catches light from above, an
  object has a very quiet light on its upper part (`--light-card`, a
  `background-image`), and a small shadow stands under it. A person sees an object,
  never a gradient or an outline.
- **Light mode shows it with shadow.** A white object has a thin edge and a soft
  shadow. `--light-card` is `none`.
- The value `none` is valid only as a whole. Inside a list of shadows it makes the
  whole declaration invalid, and the edge beside it disappears too.
- The light on an object is two or three levels of 255 over 200px. The browser mixes
  neighbouring levels, so it shows no bands. There is no blur and no filter.

## Ink floors

Every ink is **solved per theme** against every plane it can land on, the ones that
lie over a host included, each over the side list, the sheet, a card and a menu.
Floors: `--text` 7:1, `--text-soft` and `--muted` 4.5:1, every status `-ink`
4.5:1, `--text-disabled` 3.5:1, `--faint` and `--idle` 3:1 (they label, they do
not carry prose). `--text` and `--text-soft` are also solved over a control.

A status `-ink` is also solved over its own `-bg` on each of these planes.

A switch has one light knob in both modes, `--control-knob`. It clears 3:1 on the grey
track (`--control-edge`) and on the track of a switch that is on (`--control-on`), which is
the accent, deeper only where the knob would be lost on it. Both tracks clear 3:1 on the
sheet, a card and a menu.

`--placeholder` is `--muted`: placeholder text is prose that a person reads before
typing. Never set small text below `--muted`, and never put prose on a status hue's
base value. Dark mode has the same floors as light mode.

## Lines

A line states the ratio it must clear, not its alpha, and the alpha is solved per
theme and mode against each host: `--hair` 1.1:1, `--edge-raised` 1.12 to 1.14:1,
`--edge` 1.12 to 1.17:1, `--field-edge-focus` 1.9:1 in dark mode and 1.75:1 in light
mode. `--field-edge` is clear at rest: the field's fill says where it is.

## More contrast

With the system's "more contrast" setting, every line, field, control and object
takes `--control-edge`, a 3:1 line (`foundation.css`). No height rests on tone or
shadow alone there. A new elevation or line token joins that rule in the same change.

## Status grounds

The ground of a status word and of a changed line in a diff is a bright and clear
version of the status hue, laid over its plane (`TINT`). The hue itself is too dull
for it: a dark amber over white turns beige, and a soft one over near-black turns
brown.

## Waiting hue and invariants

The waiting hue is the same in every theme, so "needs you" reads alike everywhere.
Radii, spacing, motion and layer indices do not depend on the theme either.

## Categorical hues

Categorical hues identify a thing (a repo, an agent, a saved view). They carry no
state and are **derived, not seeded**; the `skill` seed is the only authored value
behind them:

> `--id-N` = `skill` converted to OKLCH, then hue-rotated by `(N − 2) × 60°`, with
> L and C clamped into the per-mode band — dark `L 0.72–0.80`, `C 0.075–0.135`;
> light `L 0.46–0.54`, `C 0.085–0.150` — and chroma reduced until the result is
> in sRGB gamut. `--id-2` keeps the `skill` hue (zero rotation); the same
> lightness, chroma, and gamut constraints still apply.

Six evenly spaced hues at one lightness and one chroma read as one family, and no
single category shouts.

## Syntax inks

Code is coloured by kind in three hues and a comment ink (`SYNTAX` in
`tools/theme-derivation.mjs`):

| Token | Kinds | OKLCH hue |
|---|---|---|
| `--syn-keyword` | keywords; `--syn-attribute`: attributes and the keys of JSON, YAML and CSS | 305° |
| `--syn-string` | strings; `--syn-number`: numbers and constants | 195° |
| `--syn-function` | functions; `--syn-type` and `--syn-tag`: types and markup tags | 250° |
| `--syn-comment` | comments | the `ink` seed's |

- **Hue and chroma are fixed,** the same in every theme, like the waiting hue,
  so code reads alike everywhere: chroma 0.085 dark and 0.10 light, from a
  designed L* of 74 dark and 42 light. Only lightness is solved.
- **The hues sit between the status hues** (blocked ~25°, waiting ~70°,
  verified ~150°): no token reads as a state, and a changed line's ground keeps
  its meaning.
- **Each ink clears 4.5:1 on every plane code sits on:** `--surface`, `--well`
  and `--card`, and the diff grounds over `--surface` and `--well`.
- **A comment is the theme's own ink,** its chroma offset by +0.02 (none for an
  achromatic ink), solved outward from the sheet's lightness so it lands on the
  4.5 floor. It recedes by lightness, never by italics.
- A kind that needs no hue of its own is an alias, so the token layer alone
  decides whether two kinds share a colour. Plain identifiers and punctuation
  take the line's ink.

## Completeness and integration

`tools/build-themes.mjs` is the only place theme colour is authored: it holds the
seeds. `tools/theme-derivation.mjs` holds the derivation as pure functions. Together
they emit `themes.css` (what the app loads) and `theme-tokens.json` (the same data
with seeds, floors, heights and measurements, for tooling). Every theme has every
token in both modes.

```bash
node tools/build-themes.mjs           # regenerate both files
node tools/build-themes.mjs --check   # CI: fails if output is stale or a floor breaks
```

The theme carrier is the **root element**:

```html
<html data-theme="umber" data-mode="dark">
```

Theme names are lowercase; `data-mode` is `light`, `dark`, or **omitted** to follow
`prefers-color-scheme`. It must sit on `<html>`: on an inner wrapper, `body` falls
outside the token scope.

- Read values from the generated CSS. Never compute a derivation at runtime, never
  pick a value for one theme by hand, never edit the generated files.
- A new token goes into the generator, so every theme gets it in the same change.
- To remove a theme, remove its seeds and its name in `TASK_MANAGER_THEME_PRESETS`
  (`src/shared/agent.ts`). A stored choice of it then gives the default theme.
- `--check` fails on a stale generated file, an incomplete token set, planes out of
  order or less than 2 L* apart, a field closer than 2.5 L* to its host, an ink under
  its floor, a status ink under its floor on its own ground, a syntax ink under 4.5:1
  on a code plane or a diff ground, a `--focus-ring` under 3:1 on any plane, and the knob
  or a track of a switch under 3:1.

`theme-tokens.json` records the measured worst case of each floor.
