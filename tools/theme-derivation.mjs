/* theme-derivation.mjs — the whole theme derivation, as pure functions.
 *
 * Authored input is six seeds per theme per mode. Everything else is derived
 * here and nowhere else. No node APIs, no I/O: build-themes.mjs is the only
 * file that touches the filesystem, so this module can also be loaded by tests
 * and by the audit tooling.
 *
 * Design contract (docs/design/THEMES.md):
 *   1. Window, sheet, object and floating layer are heights in perceived
 *      lightness, and every plane of a theme has one hue and one chroma.
 *   2. A field, a control and a state lie over their host, so they differ from
 *      it on every plane.
 *   3. A height is one whole token: its edge, its light and its shadow.
 *   4. Every ink is SOLVED against every plane it can land on, never picked.
 *   5. Two themes may differ in hue and chroma only. All structure is shared.
 */

/* ------------------------------------------------------------------ */
/* Colour maths                                                        */
/* ------------------------------------------------------------------ */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function hexToRgb(hex) {
  const h = hex.trim().replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  const to = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${to(r)}${to(g)}${to(b)}`;
}

const toLinear = (c) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const fromLinear = (v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

export function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio. Both inputs opaque sRGB. */
export function contrast(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** CIE L* — the scale the audit measures surface steps in. */
export function lstar(rgb) {
  const y = relativeLuminance(rgb);
  return y <= 216 / 24389 ? (y * 24389) / 27 : Math.cbrt(y) * 116 - 16;
}

export function rgbToOklab([r, g, b]) {
  const R = toLinear(r);
  const G = toLinear(g);
  const B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

export function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ];
}

export function rgbToOklch(rgb) {
  const [L, a, b] = rgbToOklab(rgb);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L, C: Math.hypot(a, b), h };
}

const inGamut = ([r, g, b]) => [r, g, b].every((v) => v >= -0.5 && v <= 255.5);

/** OKLCH → sRGB, reducing chroma until the result is representable. */
export function oklch({ L, C, h }) {
  const rad = (h * Math.PI) / 180;
  let c = Math.max(0, C);
  for (let i = 0; i < 60; i += 1) {
    const rgb = oklabToRgb([clamp(L, 0, 1), Math.cos(rad) * c, Math.sin(rad) * c]);
    if (inGamut(rgb)) return rgb.map((v) => clamp(v, 0, 255));
    c *= 0.94;
  }
  return oklabToRgb([clamp(L, 0, 1), 0, 0]).map((v) => clamp(v, 0, 255));
}

/** Same hue and chroma, moved to a target CIE L*. */
export function atLstar({ C, h }, target) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (lstar(oklch({ L: mid, C, h })) < target) lo = mid;
    else hi = mid;
  }
  return oklch({ L: (lo + hi) / 2, C, h });
}

/** Composite an alpha colour over an opaque plane. */
export function over(rgba, plane) {
  const a = rgba[3];
  return [0, 1, 2].map((i) => rgba[i] * a + plane[i] * (1 - a));
}

const rgba = (rgb, a) =>
  `rgba(${rgb.slice(0, 3).map((v) => Math.round(v)).join(',')},${a})`;

/* ------------------------------------------------------------------ */
/* The ladder                                                          */
/* ------------------------------------------------------------------ */

/* Perceived lightness (CIE L*) of the planes. In dark mode each is an offset from the surface seed, the
 * darkest plane; in light mode it is the lightness itself, the same in every theme, so the seed gives the
 * hue and white is white. Four heights a person can tell apart: the window, the sheet, an object that
 * rests on the sheet, and what floats.
 *   - a side list and a recess (--panel) stand below the sheet, in light mode at the window's own tone:
 *     a third grey between the two reads as dirt
 *   - reference beside the work (--reference) has no edge and no shadow, so nobody takes it for an object. In dark
 *     mode it stands half way between the sheet and an object. In light mode there is no room between the two, so
 *     it takes the window's own tone below the sheet
 *   - an object (--card) stands above the sheet; in light mode it is white
 *   - code and output (--well) stand below the sheet in both modes, in light mode at that same tone
 */
export const LADDER = {
  dark: { ground: 0, well: 0.7, panel: 1.1, surface: 2.9, reference: 4.8, card: 6.7, cardHover: 8.3, overlay: 9.6 },
  light: { ground: 95, panel: 95, well: 95, surface: 97.6, reference: 95, cardHover: 98.6, card: 100, overlay: 100 }
};

/* What lies over its host as the theme's ink at an alpha: light in dark mode, shade in light mode. So a
 * field, a pointed row and a chosen row differ from the sheet, a card and a menu alike, and none of them
 * is ever a hole in a lighter plane. */
export const ALPHA = {
  dark: { hover: 0.045, press: 0.1, fieldDisabled: 0.025, field: 0.05, fieldHover: 0.08, fieldFocus: 0.08, sel: 0.09, control: 0.08, controlHover: 0.115 },
  light: { hover: 0.035, press: 0.085, fieldDisabled: 0.032, field: 0.042, fieldHover: 0.065, fieldFocus: 0.03, sel: 0.075 }
};

/* The keyboard focus halo is the one loud state (DESIGN §7.5) and a non-text
 * indicator, so it must clear 3:1 against whatever plane it is drawn over
 * (§13). Like a line, it is accent at an alpha solved per theme per mode: a
 * fixed 0.18 to 0.22 gives only 1.2 to 1.6:1. */
export const FOCUS_RING_FLOOR = 3;

/* Line weights, as CONTRAST TARGETS rather than fixed alphas — five jobs:
 *   hair           a divider INSIDE a surface, where content continues
 *   fieldEdge      the resting boundary of a filled control: input, textarea,
 *                  composer, select, segmented track, secondary button
 *   fieldEdgeFocus the strengthened neutral boundary of a focused field
 *   edgeRaised     the boundary of an OBJECT resting on its plane (a card)
 *   edge           a SEAM between structural planes, and floating overlays
 *
 * A fixed alpha over ink does not land the same way twice: 0.10 over a
 * near-white ink on Nocturne's #0A0C11 ground is a clear rim, and the same 0.10
 * inside a Paper menu at L* 22 is nothing. So each weight states the ratio it
 * must clear against BOTH surfaces it separates, and the alpha is solved per
 * theme per mode — the same discipline the inks already use, and the same reason
 * it is legitimate: a floor is a constraint, not a per-theme preference. */
export const EDGE_TARGETS = {
  dark: { hair: 1.1, fieldEdge: 1, fieldEdgeFocus: 1.9, edgeRaised: 1.12, edge: 1.12 },
  light: { hair: 1.105, fieldEdge: 1, fieldEdgeFocus: 1.75, edgeRaised: 1.14, edge: 1.17 }
};

/* Elevation. One token holds everything that a height has: its edge, the light its top edge catches, and its
 * shadow. So no component adds a rim to a shadow, and no value is ever `none` inside a list, which would
 * make the whole declaration invalid.
 *   rest     an object on the sheet: a card, a framed list, a message field
 *   control  what a person presses: a button, a select, the chosen segment
 *   pop      a menu, a tooltip, a toast
 *   modal    a dialog
 * `rim` is alpha of the ink all around, `top` alpha of the ink on the upper edge, and `drop` the shadows as
 * [y, blur, alpha]. Dark mode reads the height from the light on the edge, light mode from the shadow. */
export const ELEVATION = {
  dark: {
    rest: { rim: 0.02, top: 0.076, drop: [[1, 1, 0.4], [3, 8, 0.3]] },
    control: { rim: 0, top: 0.06, drop: [[1, 1, 0.3]] },
    pop: { rim: 0.062, top: 0.07, drop: [[1, 2, 0.4], [6, 16, 0.35], [24, 56, 0.55]] },
    modal: { rim: 0.062, top: 0.07, drop: [[1, 2, 0.4], [8, 24, 0.4], [32, 80, 0.7]] }
  },
  light: {
    rest: { rim: 0.055, top: 0, drop: [[1, 2, 0.05], [3, 8, 0.035]] },
    control: { rim: 0.1, top: 0, drop: [[1, 2, 0.085]] },
    pop: { rim: 0.085, top: 0, drop: [[1, 3, 0.07], [6, 16, 0.09], [16, 40, 0.09]] },
    modal: { rim: 0.08, top: 0, drop: [[2, 6, 0.06], [12, 32, 0.1], [28, 72, 0.1]] }
  }
};

/* Dark mode only: the light that falls on the upper part of an object, as alpha of the ink, and how far down. */
export const OBJECT_LIGHT = { alpha: 0.012, reach: '200px' };

/* Below this chroma a seed is grey and its hue angle is rounding noise. Nothing
 * derived from it may be tinted. */
export const ACHROMATIC = 0.002;

/* Ink targets: contrast floors, solved per theme against every plane. */
export const INK_FLOORS = {
  '--text': 7,
  '--text-soft': 4.5,
  '--muted': 4.5,
  '--placeholder': 4.5,
  '--text-disabled': 3.5,
  '--faint': 3,
  '--idle': 3,
  '--accent-ink': 4.5,
  '--waiting-ink': 4.5,
  '--blocked-ink': 4.5,
  '--verified-ink': 4.5,
  '--id-*': 3,
  '--syn-*': 4.5
};

/* The ground of a status word, and of a changed line in a diff: a bright and clear version of the status hue, laid
 * over its plane. The hue itself is too dull for it: over white a dark amber turns beige, and over near-black a
 * soft one turns brown. */
export const TINT = {
  dark: { pct: 0.15, hover: 0.23, diff: 0.1, L: 0, C: 0.14 },
  light: { pct: 0.25, hover: 0.34, diff: 0.13, L: 0.8, C: 0.16 }
};

/* Syntax inks: three OKLCH hues, the same in every theme so code reads alike
 * everywhere: structure (keywords, and the keys and attributes that name a
 * value), values (strings, numbers, constants) and names (functions, types,
 * tags). They sit in the gaps between the status hues (blocked ~25°, waiting
 * ~75°, verified ~150°), so no token reads as a state and a changed line keeps
 * its meaning. One low chroma and one designed lightness per mode keep any kind
 * from shouting; only the lightness is solved, on the planes code sits on and
 * the diff tints over them. A comment is the theme's own ink, a little chroma
 * off grey, solved out to the floor, so it recedes without italics. */
export const SYNTAX = {
  hues: { keyword: 305, string: 195, function: 250 },
  chroma: { dark: 0.085, light: 0.1 },
  lstar: { dark: 74, light: 42 },
  commentChroma: 0.02
};
export const SYNTAX_TOKENS = [
  '--syn-keyword',
  '--syn-string',
  '--syn-function',
  '--syn-comment',
  '--syn-number',
  '--syn-type',
  '--syn-tag',
  '--syn-attribute'
];

/* Solve with a little headroom so a later seed nudge does not break CI. */
const MARGIN = 1.045;

/** The smallest alpha of `ink` that clears `target` against every host it can
 *  be drawn on. A line is composited over the plane it sits on, so the check is
 *  the composite against that same plane — done for each host, worst wins. */
function solveEdgeAlpha(ink, hosts, target, roundUp = false) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i += 1) {
    const a = (lo + hi) / 2;
    const ok = hosts.every((h) => contrast(over([...ink.slice(0, 3), a], h), h) >= target);
    if (ok) hi = a;
    else lo = a;
  }
  return (roundUp ? Math.ceil(hi * 1000) : Math.round(hi * 1000)) / 1000;
}

/* The planes an ink can land on. Solved against all of them, not just the sheet. */
export const PLANE_TOKENS = [
  '--ground',
  '--panel',
  '--reference',
  '--surface',
  '--well',
  '--field',
  '--field-hover',
  '--field-focus',
  '--field-disabled',
  '--sel',
  '--card',
  '--card-hover',
  '--overlay'
];

/** The waiting hue is shared by every theme so "needs you" reads the same
 *  everywhere — it is the one hue that must not be theme-specific, and that
 *  includes Umber, whose own accent is also warm. Moved away from it, it would
 *  read there as a second, muddier brown. Form tells the two apart, not hue: a
 *  status is a -bg pill with -ink text beside a word, and the accent never
 *  appears on a status pill (DESIGN §2.7). The build reports the proximity
 *  instead of correcting the colour. */
const WAITING = {
  dark: { L: 0.79, C: 0.11, h: 69 },
  light: { L: 0.62, C: 0.135, h: 68 }
};
const HUE_SEPARATION = 24;

function hueDistance(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/* Designed ink ladder, in CIE L*. These are the values the product already
 * reads well at; the solver only moves an ink when a plane change would push it
 * under its floor. An ink is never picked to "look right" and never left
 * unverified. */
const INK_TARGETS = {
  dark: { textSoft: 74, muted: 59, faint: 47, disabled: 52, idle: 48.5 },
  light: { textSoft: 30, muted: 45, faint: 56, disabled: 52, idle: 55 }
};

/** Verify at a designed L*, then push away from the planes only as far as the
 *  floor demands. Returns sRGB. */
function solveInk({ C, h }, planes, floor, mode, designedLstar) {
  const target = floor * MARGIN;
  const worst = (rgb) => planes.reduce((min, p) => Math.min(min, contrast(rgb, p)), Infinity);
  const start = designedLstar === undefined ? (mode === 'dark' ? 55 : 55) : designedLstar;
  let candidate = atLstar({ C, h }, start);
  if (worst(candidate) >= target) return candidate;
  const dir = mode === 'dark' ? 1 : -1;
  for (let l = start + dir * 0.5; l >= 0 && l <= 100; l += dir * 0.5) {
    candidate = atLstar({ C, h }, l);
    if (worst(candidate) >= target) return candidate;
  }
  return candidate;
}

/* ------------------------------------------------------------------ */
/* Derivation                                                          */
/* ------------------------------------------------------------------ */

export function deriveVariant(seeds, mode) {
  const dark = mode === 'dark';
  const step = LADDER[mode];
  const alpha = ALPHA[mode];

  const seedSurface = hexToRgb(seeds.surface);
  const seedInk = hexToRgb(seeds.ink);
  const accentSeed = rgbToOklch(hexToRgb(seeds.accent));
  const addedSeed = rgbToOklch(hexToRgb(seeds.added));
  const removedSeed = rgbToOklch(hexToRgb(seeds.removed));
  const skillSeed = rgbToOklch(hexToRgb(seeds.skill));

  const surfaceChroma = rgbToOklch(seedSurface);
  const anchor = lstar(seedSurface);

  /* Chroma is held across the ladder: every plane of a theme has one hue and one amount of colour, so no plane
   * looks tinted beside another. */
  const plane = (L) => atLstar(surfaceChroma, dark ? anchor + L : L);

  const ground = plane(step.ground);
  const panel = plane(step.panel);
  const surface = plane(step.surface);
  const reference = plane(step.reference);
  const well = plane(step.well);
  const card = plane(step.card);
  const cardHover = plane(step.cardHover);
  const overlay = plane(step.overlay);

  /* Solved on the emitted (rounded) colours, so the check measures what ships. */
  const emitted = (rgb) => hexToRgb(rgbToHex(rgb));
  const hosts = [panel, surface, reference, card, overlay].map(emitted);
  const laid = (key) => hosts.map((host) => over([...seedInk, alpha[key]], host));
  const [field, fieldHover, fieldFocus, fieldDisabled, sel] = ['field', 'fieldHover', 'fieldFocus', 'fieldDisabled', 'sel'].map(laid);
  /* What a person presses: light over its host in dark mode, a white object in light mode. */
  const controls = dark ? [...laid('control'), ...laid('controlHover')] : [];

  const solid = [ground, panel, surface, reference, well, card, cardHover, overlay].map(emitted);
  const planes = [...solid, ...field, ...fieldHover, ...fieldFocus, ...fieldDisabled, ...sel];

  /* ---- ink ---- */
  const inkOk = rgbToOklch(seedInk);
  const T = INK_TARGETS[mode];
  /* A control carries its label and its value, never quiet words. */
  const text = solveInk(inkOk, [...planes, ...controls], INK_FLOORS['--text'], mode, lstar(seedInk));
  const textSoft = solveInk({ C: inkOk.C * 0.85, h: inkOk.h }, [...planes, ...controls], INK_FLOORS['--text-soft'], mode, T.textSoft);
  const muted = solveInk({ C: inkOk.C * 0.8, h: inkOk.h }, planes, INK_FLOORS['--muted'], mode, T.muted);
  const textDisabled = solveInk({ C: inkOk.C * 0.8, h: inkOk.h }, planes, INK_FLOORS['--text-disabled'], mode, T.disabled);
  const faint = solveInk({ C: inkOk.C * 0.8, h: inkOk.h }, planes, INK_FLOORS['--faint'], mode, T.faint);

  /* A tinted pill is a plane too. Status ink is solved against its own tint
   * over every host it can sit on, which is what stops a pill from being
   * readable on the sheet and unreadable in a menu. */
  const tints = TINT[mode];
  const tintOf = (hueRgb) => {
    const { L, C, h } = rgbToOklch(hueRgb);
    return emitted(oklch({ L: Math.max(L, tints.L), C: C < ACHROMATIC ? 0 : Math.max(C, tints.C), h }));
  };
  const withTints = (hueRgb) => [
    ...planes,
    ...[surface, card, overlay, ...field].map((p) => over([...tintOf(hueRgb), tints.pct], p))
  ];

  /* ---- accent and status hues ---- */
  const accent = oklch(accentSeed);
  const accentInk = solveInk(
    { C: accentSeed.C * 0.78, h: accentSeed.h },
    withTints(accent),
    INK_FLOORS['--accent-ink'],
    mode,
    dark ? Math.max(lstar(accent) + 6, 74) : Math.min(lstar(accent) - 8, 42)
  );

  const waitingOk = WAITING[mode];
  /* An achromatic accent cannot be confused with amber, so only a chromatic
   * accent close in hue is worth reporting. */
  const accentNearWaiting =
    accentSeed.C > 0.04 && hueDistance(accentSeed.h, waitingOk.h) < HUE_SEPARATION;
  const waiting = oklch(waitingOk);
  const waitingInk = solveInk(
    { C: waitingOk.C * (dark ? 0.78 : 0.9), h: waitingOk.h },
    withTints(waiting),
    INK_FLOORS['--waiting-ink'],
    mode,
    dark ? Math.max(lstar(waiting) + 5, 76) : 39
  );

  const blocked = oklch(removedSeed);
  const blockedInk = solveInk(
    { C: removedSeed.C * 0.78, h: removedSeed.h },
    withTints(blocked),
    INK_FLOORS['--blocked-ink'],
    mode,
    dark ? Math.max(lstar(blocked) + 8, 66) : 41.5
  );
  const verified = oklch(addedSeed);
  const verifiedInk = solveInk(
    { C: addedSeed.C * 0.78, h: addedSeed.h },
    withTints(verified),
    INK_FLOORS['--verified-ink'],
    mode,
    dark ? Math.max(lstar(verified) + 8, 70) : 41.7
  );

  /* Idle is a graphic hue (dot, bar), never prose: 3:1 like --faint. */
  const idle = solveInk({ C: inkOk.C * 0.6, h: inkOk.h }, planes, INK_FLOORS['--idle'], mode, T.idle);

  /* ---- syntax ---- */
  /* Code sits on the sheet, in a well and on a card, and a changed line lays a
   * diff tint over the sheet or the well. */
  const codeHosts = [
    surface,
    well,
    card,
    ...[verified, blocked].flatMap((hue) => [surface, well].map((p) => over([...tintOf(hue), tints.diff], p)))
  ];
  const syntaxInk = (h) =>
    solveInk({ C: SYNTAX.chroma[mode], h }, codeHosts, INK_FLOORS['--syn-*'], mode, SYNTAX.lstar[mode]);
  /* Solved outward from the sheet's own lightness, a comment stops at the floor.
   * An achromatic ink has no hue to lean on, so its comments stay grey. */
  const comment = solveInk(
    { C: inkOk.C < ACHROMATIC ? 0 : inkOk.C + SYNTAX.commentChroma, h: inkOk.h },
    codeHosts,
    INK_FLOORS['--syn-*'],
    mode,
    lstar(surface)
  );

  /* ---- primary ---- */
  /* The primary action is the ink extreme, so it carries the ink's cast rather
   * than the surface's: a cool theme keeps a cool near-black button. */
  const primaryOk = { C: inkOk.C * 1.2, h: inkOk.h };
  const primary = atLstar(primaryOk, dark ? clamp(anchor + 92, 0, 96) : 9);
  const primaryHover = atLstar(primaryOk, lstar(primary) + (dark ? 2.6 : 7.5));
  const primaryPress = atLstar(primaryOk, lstar(primary) + (dark ? -3.4 : 4));
  const onPrimary = dark
    ? atLstar({ C: surfaceChroma.C, h: surfaceChroma.h }, Math.max(anchor - 0.8, anchor * 0.6))
    : overlay;

  /* ---- categorical hues: skill, rotated, one L and one C ---- */
  const idBand = dark ? { L: [0.72, 0.8], C: [0.075, 0.135] } : { L: [0.46, 0.54], C: [0.085, 0.15] };
  const idL = clamp(skillSeed.L, idBand.L[0], idBand.L[1]);
  const idC = clamp(skillSeed.C, idBand.C[0], idBand.C[1]);
  const ids = [1, 2, 3, 4, 5, 6].map((n) =>
    oklch({ L: idL, C: idC, h: (skillSeed.h + (n - 2) * 60 + 360) % 360 })
  );

  /* ---- lines, rings, shadows ---- */
  const inkAlpha = (a) => rgba(seedInk, a);
  const shadowInk = dark
    ? oklch({ L: 0.03, C: 0, h: 0 })
    : atLstar({ C: inkOk.C, h: inkOk.h }, 8);

  const tint = (hueRgb, pct) => rgba(tintOf(hueRgb), pct);
  const elevation = ({ rim, top, drop }) => [
    ...(top ? [`inset 0 1px 0 ${inkAlpha(top)}`] : []),
    ...(rim ? [`inset 0 0 0 1px ${inkAlpha(rim)}`] : []),
    ...drop.map(([y, blur, a]) => `0 ${y}px ${blur}px ${rgba(shadowInk, a)}`)
  ].join(', ');

  /* Line weights, solved against the planes each one can be drawn on. */
  const target = EDGE_TARGETS[mode];
  const hairA = solveEdgeAlpha(seedInk, [panel, surface, card, overlay, ...field], target.hair);
  const fieldEdgeA = solveEdgeAlpha(seedInk, [...field, surface, card, overlay], target.fieldEdge);
  const fieldEdgeFocusA = solveEdgeAlpha(
    seedInk,
    [...fieldFocus, ...field, ...hosts],
    target.fieldEdgeFocus,
    true
  );
  const edgeRaisedA = solveEdgeAlpha(seedInk, [panel, surface, card], target.edgeRaised);
  const edgeA = solveEdgeAlpha(seedInk, [ground, panel, surface], target.edge);
  const focusRingA = solveEdgeAlpha(emitted(accent), planes, FOCUS_RING_FLOOR, true);

  const knob = dark ? primary : onPrimary;

  const tokens = {
    /* surfaces */
    '--ground': rgbToHex(ground),
    '--panel': rgbToHex(panel),
    '--reference': rgbToHex(reference),
    '--surface': rgbToHex(surface),
    '--well': rgbToHex(well),
    '--card': rgbToHex(card),
    '--card-hover': rgbToHex(cardHover),
    '--overlay': rgbToHex(overlay),

    /* controls */
    '--field': inkAlpha(alpha.field),
    '--field-hover': inkAlpha(alpha.fieldHover),
    '--field-focus': inkAlpha(alpha.fieldFocus),
    '--field-disabled': inkAlpha(alpha.fieldDisabled),
    '--control': dark ? inkAlpha(alpha.control) : rgbToHex(card),
    '--control-hover': dark ? inkAlpha(alpha.controlHover) : rgbToHex(cardHover),
    '--focus-ring': rgba(accent, focusRingA),
    '--field-focus-ring': 'var(--focus-ring)',

    /* row and control states */
    '--hover': inkAlpha(alpha.hover),
    '--sel': inkAlpha(alpha.sel),
    '--press': inkAlpha(alpha.press),
    '--hair': inkAlpha(hairA),
    '--field-edge': inkAlpha(fieldEdgeA),
    '--field-edge-focus': inkAlpha(fieldEdgeFocusA),
    '--edge-raised': inkAlpha(edgeRaisedA),
    '--edge': inkAlpha(edgeA),
    '--control-edge': rgbToHex(
      solveInk({ C: inkOk.C * 0.6, h: inkOk.h }, [...field, card, surface], 3, mode, dark ? 45 : 58)
    ),
    /* A switch: its knob is the light end of the ink ramp in both modes. The track of one that is on is the accent,
     * deeper only where the knob would be lost on it. */
    '--control-knob': rgbToHex(knob),
    '--control-on': rgbToHex(solveInk(accentSeed, [knob], 3, 'light', lstar(accent))),

    /* ink */
    '--text': rgbToHex(text),
    '--text-soft': rgbToHex(textSoft),
    '--muted': rgbToHex(muted),
    '--faint': rgbToHex(faint),
    '--placeholder': 'var(--muted)',
    '--text-disabled': rgbToHex(textDisabled),

    /* primary action */
    '--primary': rgbToHex(primary),
    '--primary-hover': rgbToHex(primaryHover),
    '--primary-press': rgbToHex(primaryPress),
    '--primary-disabled': inkAlpha(alpha.fieldDisabled),
    '--on-primary': rgbToHex(onPrimary),

    /* accent — also the "working / active" hue */
    '--accent': rgbToHex(accent),
    '--accent-ink': rgbToHex(accentInk),
    '--accent-soft': tint(accent, tints.pct),

    /* status */
    '--waiting': rgbToHex(waiting),
    '--waiting-ink': rgbToHex(waitingInk),
    '--waiting-bg': tint(waiting, tints.pct),
    '--blocked': rgbToHex(blocked),
    '--blocked-ink': rgbToHex(blockedInk),
    '--blocked-bg': tint(blocked, tints.pct),
    '--blocked-bg-hover': tint(blocked, tints.hover),
    '--verified': rgbToHex(verified),
    '--verified-ink': rgbToHex(verifiedInk),
    '--verified-bg': tint(verified, tints.pct),
    '--idle': rgbToHex(idle),
    '--idle-bg': 'var(--field)',
    '--diff-added-bg': tint(verified, tints.diff),
    '--diff-removed-bg': tint(blocked, tints.diff),
    '--scrim': `color-mix(in srgb, var(--ground) ${dark ? 68 : 60}%, transparent)`,

    /* syntax; each kind after the comment shares a hue named above it */
    '--syn-keyword': rgbToHex(syntaxInk(SYNTAX.hues.keyword)),
    '--syn-string': rgbToHex(syntaxInk(SYNTAX.hues.string)),
    '--syn-function': rgbToHex(syntaxInk(SYNTAX.hues.function)),
    '--syn-comment': rgbToHex(comment),
    '--syn-number': 'var(--syn-string)',
    '--syn-type': 'var(--syn-function)',
    '--syn-tag': 'var(--syn-function)',
    '--syn-attribute': 'var(--syn-keyword)',

    /* categorical */
    ...Object.fromEntries(ids.map((rgb, i) => [`--id-${i + 1}`, rgbToHex(rgb)])),

    /* elevation: each value is whole (see ELEVATION) */
    '--light-card': dark ? `linear-gradient(${inkAlpha(OBJECT_LIGHT.alpha)}, transparent min(100%, ${OBJECT_LIGHT.reach}))` : 'none',
    '--shadow-card': elevation(ELEVATION[mode].rest),
    '--shadow-control': elevation(ELEVATION[mode].control),
    '--shadow-pop': elevation(ELEVATION[mode].pop),
    '--shadow-modal': elevation(ELEVATION[mode].modal)
  };

  return { tokens, accentNearWaiting };
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

export function measureVariant(tokens) {
  const resolve = (t) => {
    let v = tokens[t];
    let guard = 0;
    while (typeof v === 'string' && v.startsWith('var(') && guard < 5) {
      v = tokens[v.slice(4, -1).trim()];
      guard += 1;
    }
    return hexToRgb(v);
  };
  const isDark = lstar(resolve('--surface')) < 50;
  const edgeTarget = EDGE_TARGETS[isDark ? 'dark' : 'light'];
  /* A control plane that is light over its host counts once per host. */
  const HOSTS = ['--panel', '--surface', '--reference', '--card', '--overlay'];
  const laid = (token) => {
    const match = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/u.exec(tokens[token]);
    return match ? HOSTS.map((host) => [`${token} over ${host}`, over(match.slice(1).map(Number), resolve(host))]) : [[token, resolve(token)]];
  };
  const named = PLANE_TOKENS.flatMap(laid);
  const planes = named.map(([, rgb]) => rgb);
  const check = (token, floor) => {
    const rgb = resolve(token);
    const worstPlane = planes.reduce(
      (acc, p, i) => {
        const c = contrast(rgb, p);
        return c < acc.ratio ? { ratio: c, plane: named[i][0] } : acc;
      },
      { ratio: Infinity, plane: '' }
    );
    return { token, floor, ...worstPlane, pass: worstPlane.ratio >= floor };
  };
  const checkEdge = (token, hosts, floor) => {
    const value = tokens[token];
    const match = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/u.exec(value);
    if (!match) throw new Error(`${token} must be an rgba color`);
    const line = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    const worstHost = hosts.flatMap(laid).reduce(
      (acc, [host, hostRgb]) => {
        const ratio = contrast(over(line, hostRgb), hostRgb);
        return ratio < acc.ratio ? { ratio, plane: host } : acc;
      },
      { ratio: Infinity, plane: '' }
    );
    return { token, floor, ...worstHost, pass: worstHost.ratio >= floor };
  };

  const fieldEdge = checkEdge(
    '--field-edge',
    ['--field', '--surface', '--card', '--overlay'],
    edgeTarget.fieldEdge
  );
  const fieldEdgeFocus = checkEdge(
    '--field-edge-focus',
    ['--field-focus', '--field', '--surface', '--card', '--overlay'],
    edgeTarget.fieldEdgeFocus
  );

  const results = [
    check('--text', 7),
    check('--text-soft', 4.5),
    check('--muted', 4.5),
    check('--placeholder', 4.5),
    check('--text-disabled', 3.5),
    check('--faint', 3),
    check('--idle', 3),
    check('--accent-ink', 4.5),
    check('--waiting-ink', 4.5),
    check('--blocked-ink', 4.5),
    check('--verified-ink', 4.5),
    fieldEdgeFocus,
    checkEdge('--focus-ring', PLANE_TOKENS, FOCUS_RING_FLOOR),
    ...[1, 2, 3, 4, 5, 6].map((n) => check(`--id-${n}`, 3)),
    ...['--control-edge', '--control-on'].flatMap((track) =>
      ['--control-knob', '--surface', '--card', '--overlay'].map((beside) => {
        const ratio = contrast(resolve(track), resolve(beside));
        return { token: `${track} beside ${beside}`, floor: 3, ratio, plane: beside, pass: ratio >= 3 };
      })
    )
  ];

  /* Status ink must also clear its own tint, composited over the planes a pill
   * can sit on. The tint is alpha, so the check is real rather than notional. */
  const alphaColor = (token) => /^rgba\((.+)\)$/u.exec(tokens[token])[1].split(',').map(Number);
  for (const [ink, tint] of [
    ['--waiting-ink', '--waiting-bg'],
    ['--blocked-ink', '--blocked-bg'],
    ['--verified-ink', '--verified-bg'],
    ['--accent-ink', '--accent-soft']
  ]) {
    const inkRgb = resolve(ink);
    for (const [host, hostRgb] of ['--surface', '--card', '--overlay', '--field'].flatMap(laid)) {
      const bg = over(alphaColor(tint), hostRgb);
      results.push({
        token: `${ink} on ${tint} over ${host}`,
        floor: 4.5,
        ratio: contrast(inkRgb, bg),
        plane: host,
        pass: contrast(inkRgb, bg) >= 4.5
      });
    }
  }

  /* Syntax ink must clear its floor wherever code sits: the sheet, a well, a
   * card, and a changed line's tint over the sheet or the well. */
  const codeHosts = [
    ...['--surface', '--well', '--card'].map((host) => [host, resolve(host)]),
    ...['--diff-added-bg', '--diff-removed-bg'].flatMap((tint) =>
      ['--surface', '--well'].map((host) => [`${tint} over ${host}`, over(alphaColor(tint), resolve(host))])
    )
  ];
  for (const token of SYNTAX_TOKENS) {
    const ink = resolve(token);
    const worst = codeHosts.reduce(
      (acc, [plane, rgb]) => {
        const ratio = contrast(ink, rgb);
        return ratio < acc.ratio ? { ratio, plane } : acc;
      },
      { ratio: Infinity, plane: '' }
    );
    results.push({ token, floor: INK_FLOORS['--syn-*'], ...worst, pass: worst.ratio >= INK_FLOORS['--syn-*'] });
  }

  /* The ladder itself: no plane is darker than the one below it, and window, sheet and object are at least two
   * steps of L* apart. --field is no rung: it is laid over its host, so it is checked for separation. */
  const L = (t, host = '--surface') => lstar(new Map(laid(t)).get(`${t} over ${host}`) ?? resolve(t));
  const ladder = ['--ground', '--panel', '--surface', '--card', '--overlay'];
  const monotonic = ladder.every(
    (t, i) => i === 0 || L(t) >= L(ladder[i - 1])
  ) && L('--surface') - L('--ground') >= 2 && L('--card') - L('--surface') >= 2
    && ['--surface', '--card'].every((plane) => Math.abs(L('--reference') - L(plane)) >= 1.5);
  const separated =
    Math.abs(L('--field') - L('--surface')) >= 2.5 && Math.abs(L('--field', '--card') - L('--card')) >= 2.5
    && ['--panel', '--card'].every((host) => Math.abs(L('--sel', host) - L('--hover', host)) >= 2.5);
  const steps = {
    'field vs surface': L('--field') - L('--surface'),
    'card vs surface': L('--card') - L('--surface'),
    'card vs field': L('--card') - L('--field', '--card'),
    'overlay vs card': L('--overlay') - L('--card'),
    'sel vs surface': L('--sel') - L('--surface'),
    'field-hover vs field': L('--field-hover') - L('--field'),
    'field-focus vs field': L('--field-focus') - L('--field'),
    'card-hover vs card': L('--card-hover') - L('--card')
  };

  return {
    results,
    steps,
    monotonic,
    separated,
    edgeFocusSeparated: fieldEdgeFocus.ratio - fieldEdge.ratio >= 0.25,
    failures: results.filter((r) => !r.pass)
  };
}
