#!/usr/bin/env node
// The parts are the only place that draws (DESIGN.md §10). Three rules:
//   1. Outside src/renderer/parts a component has no element, class or style of its own, and there is no stylesheet.
//   2. A part's stylesheet names only the classes that its own component sets. What a place decides, it says in a variable.
//   3. The set is closed: src/renderer/parts/set.json names it, and docs/design/PARTS.md, which this writes from the code
//      (`npm run write:parts`), shows each part, its properties and their values.
// The places that are left for the first two rules are counted in tools/design-baseline.json. The count only goes down.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { compareRatchets } from './design-baseline.mjs';

const root = path.resolve(import.meta.dirname, '..');
const renderer = path.join(root, 'src/renderer');
const partsDirectory = path.join(renderer, 'parts');
const listFile = path.join(root, 'docs/design/PARTS.md');
const read = (file) => readFileSync(file, 'utf8');
const everyFile = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? everyFile(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
const parse = (file) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const lineIn = (source, node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;

/** Each element, class, style and stylesheet outside the parts, by file and line. */
function drawnOutside() {
  const found = [];
  for (const file of everyFile(renderer).filter((name) => !name.startsWith(partsDirectory + path.sep) && !name.includes('.test.'))) {
    const name = path.relative(root, file);
    if (file.endsWith('.css') && path.basename(file) !== 'foundation.css') found.push(`${name}:1`);
    if (!file.endsWith('.tsx')) continue;
    const source = parse(file);
    (function visit(node) {
      const element = (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^[a-z]/.test(node.tagName.getText(source));
      if (element || (ts.isJsxAttribute(node) && /^(?:className|style)$/.test(node.name.getText(source)))) found.push(`${name}:${lineIn(source, node)}`);
      ts.forEachChild(node, visit);
    })(source);
  }
  return found;
}

/** Each class in a part's stylesheet that its component, or a file that parts share, does not set. The root of the app says how it is used, so it is no part's. */
function drawsAnother() {
  const found = [];
  const shared = everyFile(partsDirectory).filter((name) => /^[a-z].*\.tsx?$/.test(path.basename(name)) && !name.includes('.test.')).map(read).join('\n');
  for (const file of everyFile(partsDirectory).filter((name) => /^[A-Z].*\.css$/.test(path.basename(name)))) {
    const own = read(file.replace(/\.css$/, '.tsx')) + shared;
    const css = read(file).replace(/\/\*[\s\S]*?\*\/|url\("[^"]*"\)/g, (text) => text.replace(/[^\n]/g, ' '));
    for (const rule of css.matchAll(/([^{};]+)\{/g)) {
      if (rule[1].trim().startsWith('@')) continue;
      for (const [, name] of rule[1].matchAll(/\.(-?[a-z_][\w-]*)/gi)) {
        if (name === 'app-shell' || new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(own) || new RegExp(`(?<![\\w-])${name.replace(/--?[a-z]+$/, '')}-{1,2}\\$\\{`).test(own)) continue;
        found.push(`${path.relative(root, file)}:${css.slice(0, rule.index + rule[1].length).split('\n').length} .${name}`);
      }
    }
  }
  return found;
}

/** The words of a comment before a node, on one line. */
const saidOf = (source, node) => {
  const comment = ts.getLeadingCommentRanges(source.text, node.getFullStart())?.at(-1);
  const text = comment ? source.text.slice(comment.pos, comment.end) : '';
  return text.startsWith('/**') ? text.slice(3, -2).replace(/^\s*\* ?/gm, '').replace(/ \(DESIGN\.md[^)]*\)/g, '').replace(/\s+/g, ' ').trim() : '';
};
/** The names that the parts give to a few words, such as the tones, so the list shows the words. */
const wordsOf = new Map(everyFile(partsDirectory).filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.')).flatMap((file) => {
  const source = parse(file);
  return source.statements.filter((node) => ts.isTypeAliasDeclaration(node) && ts.isUnionTypeNode(node.type) && node.type.types.every((type) => ts.isLiteralTypeNode(type))).map((node) => [node.name.text, node.type.getText(source)]);
}));
const valueOf = (source, type) => (type ? type.getText(source).replace(/^\w+$/, (name) => wordsOf.get(name) ?? name) : '');
const short = (text) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

/** The properties of a component, as its file writes them: a type in the same file is read, and one from another file is named. */
function propertiesOf(source, type) {
  if (!type) return [];
  if (ts.isTypeLiteralNode(type) || ts.isInterfaceDeclaration(type)) {
    return [
      ...(type.heritageClauses ?? []).flatMap((clause) => clause.types.flatMap((base) => named(source, base, base.expression, base.typeArguments))),
      ...type.members.map((member) => ({
        name: `${member.name.getText(source)}${member.questionToken ? '' : ' *'}`,
        value: ts.isMethodSignature(member) ? `(${member.parameters.map((parameter) => parameter.getText(source)).join(', ')}) => ${member.type?.getText(source) ?? 'void'}` : valueOf(source, member.type),
        says: saidOf(source, member)
      }))
    ];
  }
  if (ts.isParenthesizedTypeNode(type)) return propertiesOf(source, type.type);
  if (ts.isIntersectionTypeNode(type)) return type.types.flatMap((one) => propertiesOf(source, one));
  if (ts.isUnionTypeNode(type)) return type.types.flatMap((one, index) => propertiesOf(source, one).map((property) => (index ? { ...property, name: `or ${property.name}` } : property)));
  return ts.isTypeReferenceNode(type) ? named(source, type, type.typeName, type.typeArguments) : [{ name: 'and', value: type.getText(source) }];
}

/** The properties of a type by its name: one of the same file, or such a one without some of them. */
function named(source, type, name, [from, without] = []) {
  const asWritten = [{ name: 'and', value: type.getText(source) }];
  if (name.getText(source) === 'Omit') {
    const all = propertiesOf(source, from);
    const gone = without.getText(source).match(/[\w-]+/g);
    return all.length === 1 && all[0].name === 'and' ? asWritten : all.filter((property) => !gone.includes(property.name.replace(/ \*$/, '')));
  }
  const own = source.statements.find((node) => (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.name.text === name.getText(source));
  return own ? propertiesOf(source, ts.isTypeAliasDeclaration(own) ? own.type : own) : asWritten;
}

/** The components that a file exports, in its order. */
function componentsOf(file) {
  const source = parse(file);
  const exported = (node) => node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
  const found = [];
  for (const node of source.statements.filter(exported)) {
    if (ts.isFunctionDeclaration(node) && /^[A-Z]/.test(node.name.text)) found.push({ name: node.name.text, says: saidOf(source, node), properties: propertiesOf(source, node.parameters[0]?.type) });
    if (!ts.isVariableStatement(node)) continue;
    const [one] = node.declarationList.declarations;
    const made = one.initializer && ts.isCallExpression(one.initializer) ? one.initializer : undefined;
    if (!/^[A-Z][a-z]/.test(one.name.getText(source)) || !made || !/^(?:memo|forwardRef)$/.test(made.expression.getText(source))) continue;
    found.push({ name: one.name.getText(source), says: saidOf(source, node), properties: propertiesOf(source, made.typeArguments?.[1] ?? made.arguments[0]?.parameters?.[0]?.type) });
  }
  return found;
}

function writeList(set) {
  const text = [
    '# Parts', '',
    '<!-- Written by `npm run write:parts` from `src/renderer/parts`. Do not edit. -->', '',
    'Everything that a page is made of. `DESIGN.md` §10 says which part a job takes, and `npm run dev:renderer` shows each one with all its states at `/src/dev/parts.html`. A property with `*` is needed. A new part, a new property or a new value is a line here.', ''
  ];
  for (const [kind, names] of Object.entries(set)) {
    text.push(`## ${kind}`, '');
    for (const name of names) {
      const components = componentsOf(path.join(partsDirectory, `${name}.tsx`));
      const main = components.find((component) => component.name === name);
      if (!main) throw new Error(`src/renderer/parts/${name}.tsx exports no ${name}`);
      text.push(`### ${name}`, '', main.says, '');
      if (main.properties.length) text.push('| Property | Value | |', '| --- | --- | --- |', ...main.properties.map((property) => `| \`${property.name}\` | \`${short(property.value)}\` | ${short(property.says ?? '')} |`), '');
      const others = components.filter((component) => component !== main);
      if (others.length) text.push(`Also here: ${others.map((component) => `\`${component.name}\``).join(', ')}.`, '');
    }
  }
  return `${text.join('\n').trimEnd()}\n`;
}

const set = JSON.parse(read(path.join(partsDirectory, 'set.json')));
const inSet = Object.values(set).flat();
const there = everyFile(partsDirectory).map((name) => path.basename(name)).filter((name) => /^[A-Z]\w*\.tsx$/.test(name)).map((name) => name.slice(0, -4));
const failures = [
  ...there.filter((name) => !inSet.includes(name)).map((name) => `${name} is a part that src/renderer/parts/set.json does not name`),
  ...inSet.filter((name) => !there.includes(name)).map((name) => `${name} is named in src/renderer/parts/set.json and has no file`)
];
if (!failures.length) {
  const list = writeList(set);
  if (process.argv.includes('--write')) writeFileSync(listFile, list);
  else if (read(listFile) !== list) failures.push('docs/design/PARTS.md is not what the code says; run `npm run write:parts` and read what changed');
}
// The places in the files that this branch changed come last, because a failure names the last ones.
const changed = (() => {
  try {
    return new Set(execFileSync('git', ['diff', '--name-only', 'origin/main'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'));
  } catch {
    return new Set();
  }
})();
const newestLast = (places) => places.toSorted((left, right) => Number(changed.has(left.split(':')[0])) - Number(changed.has(right.split(':')[0])));
const hits = { 'drawn-outside-the-parts': newestLast(drawnOutside()), 'draws-another-part': newestLast(drawsAnother()) };
if (process.argv.includes('--show')) console.log(hits[process.argv.at(-1)].join('\n'));
const compared = compareRatchets('parts', hits, {
  'drawn-outside-the-parts': 'an element, a class, a style or a stylesheet outside src/renderer/parts; use a part (DESIGN.md §10)',
  'draws-another-part': 'a part draws a class that is not its own; say it in a variable (DESIGN.md §10)'
});
failures.push(...compared.failures);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
if (compared.report.length > 0) console.log(compared.report.join('\n'));
console.log(`${inSet.length} parts, as docs/design/PARTS.md lists them. ${hits['drawn-outside-the-parts'].length} places outside the parts still draw, and ${hits['draws-another-part'].length} in a part draw another.`);
