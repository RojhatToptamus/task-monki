#!/usr/bin/env node
// Renderer copy and components follow DESIGN.md §5 (Words) and §10 (Components):
// no em-dash, emoji, banned word or separator glyph in interface copy, no
// ellipsis in a placeholder, no spinner, and one set of icons. Copy the model layer
// builds reaches the same screens, so it keeps the separator rule too. Native
// titles on buttons are a ratchet: their count is recorded in
// tools/design-baseline.json and may only go down. Lower the number there when a
// change removes some; never raise it.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareRatchets } from './design-baseline.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rendererDirectory = resolve(here, '../src/renderer');
const uiDirectory = resolve(rendererDirectory, 'ui');
const modelDirectory = resolve(rendererDirectory, 'model');

// A string literal, template or JSX text that carries the pattern.
const inCopy = (inner) => new RegExp(`[\`'">][^\`'"<\\n]*${inner}`, 'gu');
const separatorRule = { pattern: inCopy('\\s[·•]\\s'), message: 'middle dot or bullet joining facts in copy; give each fact its own span or words (DESIGN.md §5)' };
const rules = [
  separatorRule,
  { pattern: inCopy('\\w\\s—\\s\\w'), message: 'em-dash in interface copy (DESIGN.md §5)' },
  { pattern: /\p{Extended_Pictographic}/gu, message: 'emoji in interface copy (DESIGN.md §5)' },
  { pattern: />[^<{]*\b(?:Click|Please|successfully|Oops|Simply|Tip:|Note:)\b[^<]*</g, message: 'banned word in interface copy (DESIGN.md §5)' },
  { pattern: /placeholder=["'{`][^"'}`]*(?:…|\.\.\.)["'}`]/g, message: 'placeholder ending in an ellipsis (DESIGN.md §5)' },
  { pattern: /\b(?:Loader2?|LoaderCircle|LoaderPinwheel)\b/g, message: 'spinner icon; work in flight is the still StatusGlyph and a shimmer (DESIGN.md §6.6)' },
  { pattern: /from\s+['"][^'"]*(?:lucide|icons)[^'"]*['"]/g, message: 'icon package; every icon is Icon with a name of the set (DESIGN.md §8.3)' },
  // Icons come in the sizes DESIGN.md §8.3 names (12 only for a glyph inside a
  // 16px mark) and draw the shared --icon-line, so no component sets its own.
  { pattern: /\bsize=\{(?!(?:12|13|16|18)\})\d+\}/g, message: 'icon size outside 13, 16, 18 (12 inside a 16px mark)' },
  { pattern: /\b(?:strokeWidth|absoluteStrokeWidth)=/g, message: 'icon stroke set on the component; the line is --icon-line' }
];
// Each shared control and part has one component that draws it (DESIGN.md §10). Anywhere else its element is a copy.
const owners = [
  { pattern: /<select\b/g, owner: undefined, message: 'a native select; use Select' },
  { pattern: /type="search"/g, owner: 'SearchField.tsx', message: 'a search field of its own; use SearchField' },
  { pattern: /role="(?:listbox|option)"/g, owner: 'ChoiceList.tsx', message: 'a list of choices of its own; use Select or Picker' },
  { pattern: /role="(?:menu|menuitem\w*)"/g, owner: 'ActionMenu.tsx', message: 'a menu of its own; use ActionMenu' },
  { pattern: /@radix-ui\/react-dropdown-menu/g, owner: 'ActionMenu.tsx', message: 'a menu of its own; use ActionMenu' },
  { pattern: /@radix-ui\/react-popover/g, owner: ['Picker.tsx', 'ChoiceList.tsx'], message: 'a panel of its own; use Picker' },
  { pattern: /(?<!\[)aria-modal/g, owner: 'Dialog.tsx', message: 'a dialog of its own; use Dialog, ConfirmDialog or DialogFrame' },
  { pattern: /className=[^>]*\btm-(?:notice|field-error)\b/g, owner: 'Notice.tsx', message: 'a notice of its own; use Notice, FieldError or ActionError' },
  { pattern: /role="(?:tab|tablist)"/g, owner: 'Tabs.tsx', message: 'tabs of its own; use Tabs' },
  { pattern: /className=[^>]*\bsegmented\b/g, owner: 'Segmented.tsx', message: 'a segmented control of its own; use Segmented' },
  { pattern: /className=[^>]*\btm-(?:page|panel|section)head\b/g, owner: 'Heads.tsx', message: 'a head of its own; use PageHead, PanelHead or SectionHead' },
  { pattern: /className=[^>]*\btm-empty\b/g, owner: 'Empty.tsx', message: 'an empty state of its own; use Empty' },
  { pattern: /className=[^>]*\b(?:tm-state|status-pill)\b/g, owner: 'StatusBadge.tsx', message: 'a state of its own; use StateWord or Chip' },
  { pattern: /<(?:details|summary)\b/g, owner: 'Disclosure.tsx', message: 'a disclosure of its own; use Disclosure' },
  { pattern: /<h1\b(?![^>]*tm-titlebar__title)/g, owner: 'Heads.tsx', message: 'a page title of its own; use PageHead' },
  { pattern: /role="switch"/g, owner: 'Switch.tsx', message: 'a switch of its own; use Switch' }
];
const BUTTONS = new Set(['primary-button', 'outline-button', 'danger-button', 'ghost-button', 'link-button', 'button--sm', 'tm-iconbtn', 'tm-iconbtn--sm', 'tm-iconbtn--panel', 'segmented__btn']);
const BUTTON_CLASS = /(?<![\w-])[a-z][\w-]*?(?:btn|button)(?:--[\w-]+)?(?![\w-])/g;
const ratchets = {
  'native-title-on-button': { pattern: /<button\b[^>]*\btitle=/g, message: 'native title on a button; name it with Tooltip and state a disabled reason beside the actions (DESIGN.md §4, §10)' }
};

// Comments are blanked, so a rule explained in a comment never trips its own check.
const blankComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (match, lead) => lead + match.slice(lead.length).replace(/[^\n]/g, ' '));
const everyFile = (directory, extension) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? everyFile(resolve(directory, entry.name), extension)
    : entry.name.endsWith(extension) ? [resolve(directory, entry.name)] : []);
const sourceFiles = (directory, extension) => everyFile(directory, extension).filter((file) => !file.includes('.test.'));

const failures = [];
const ratchetHits = Object.fromEntries(Object.keys(ratchets).map((name) => [name, []]));
for (const file of sourceFiles(modelDirectory, '.ts')) {
  const source = blankComments(readFileSync(file, 'utf8'));
  const lineOf = (index) => source.slice(0, index).split('\n').length;
  for (const match of source.matchAll(separatorRule.pattern)) {
    failures.push(`model/${file.slice(modelDirectory.length + 1)}:${lineOf(match.index)} ${separatorRule.message}: ${match[0].trim().slice(0, 60)}`);
  }
}
for (const file of sourceFiles(uiDirectory, '.tsx')) {
  const source = blankComments(readFileSync(file, 'utf8'));
  const name = file.slice(uiDirectory.length + 1);
  const lineOf = (index) => source.slice(0, index).split('\n').length;
  // One component draws the set; a drawing anywhere else is an icon that does not belong to it.
  if (name !== 'Icon.tsx' && source.includes('<svg')) failures.push(`${name}:${lineOf(source.indexOf('<svg'))} a drawing of its own; use Icon (DESIGN.md §8.3)`);
  for (const { pattern, owner, message } of owners) {
    if ([owner].flat().includes(name)) continue;
    for (const match of source.matchAll(pattern)) failures.push(`${name}:${lineOf(match.index)} ${message} (DESIGN.md §10)`);
  }
  for (const [, words] of source.matchAll(/class(?:Name)?=(?:\{?["'`])([^"'`]*)/gi)) {
    for (const [found] of words.matchAll(BUTTON_CLASS)) {
      if (!BUTTONS.has(found)) failures.push(`${name} ${found} is no shared button; use one of ${[...BUTTONS].join(', ')} (DESIGN.md §10)`);
    }
  }
  for (const { pattern, message } of rules) {
    for (const match of source.matchAll(pattern)) failures.push(`${name}:${lineOf(match.index)} ${message}: ${match[0].trim().slice(0, 60)}`);
  }
  for (const [rule, { pattern }] of Object.entries(ratchets)) {
    for (const match of source.matchAll(pattern)) ratchetHits[rule].push(`${name}:${lineOf(match.index)}`);
  }
}

// Code and tests find an element by role, name, reference or piece, never by class: a class says how it looks.
const BY_CLASS = /\b(?:querySelector(?:All)?|closest|matches)(?:<[^>()]*>)?\(\s*(?:'[^'\n]*'|"[^"\n]*"|`[^`]*`)/g;
for (const extension of ['.ts', '.tsx']) for (const file of everyFile(rendererDirectory, extension)) {
  const source = blankComments(readFileSync(file, 'utf8'));
  const fail = (index) => failures.push(`${file.slice(rendererDirectory.length + 1)}:${source.slice(0, index).split('\n').length} found by class; use a role, a name, a reference or a piece (DESIGN.md §10)`);
  for (const match of source.matchAll(BY_CLASS)) if (/[\s,>(~+'"`\w\])]\.[a-z]/i.test(match[0].slice(match[0].indexOf('(') + 1).replace(/\[[^\]]*\]/g, '').replace(/\$\{[^}]*\}/g, ''))) fail(match.index);
  for (const match of source.matchAll(/\bgetElementsByClassName\b|\bclassList\.contains\b/g)) fail(match.index);
}

const compared = compareRatchets('renderer', ratchetHits, Object.fromEntries(Object.entries(ratchets).map(([name, rule]) => [name, rule.message])));
failures.push(...compared.failures);

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
if (compared.report.length > 0) console.log(compared.report.join('\n'));
console.log('Renderer copy has no em-dash, emoji, banned word, separator glyph or ellipsis placeholder; components use no spinner, one set of icons, and its sizes and line.');
