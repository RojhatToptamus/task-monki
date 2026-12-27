import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { Definition, Nodes, RootContent } from 'mdast';

/** What a reference in the words points at, by its name. */
export type Definitions = ReadonlyMap<string, Definition>;

/** One paragraph, list, table or block of code of an answer. */
export interface ProseBlock {
  node: RootContent;
  /** Where it begins in the words. It stays there while they grow, so it names the block. */
  start: number;
  /** The words it was read from. Equal words draw the same. */
  source: string;
  /** Where the words begin that it was read with: the places in its node count from there. */
  from: number;
}

export interface ReadProse {
  blocks: readonly ProseBlock[];
  definitions: Definitions;
}

const NONE: Definitions = new Map();

/**
 * Reads the blocks of one answer, again and again while it grows. Only its last two blocks can still change, so the rest is
 * not read again. Of `unfinished` words, whose end is still written or never came, the end is shown as it will read (`settledEnd`).
 */
export function proseReader(): (text: string, unfinished?: boolean) => ReadProse {
  let last: ReadProse & { text: string } = { text: '', blocks: [], definitions: NONE };
  return (text, unfinished = false) => {
    if (last.text !== text) last = { text, ...readOn(last, text) };
    const end = last.blocks.at(-1);
    if (!unfinished || !end) return last;
    const from = lineStart(text, end.start);
    const source = text.slice(from);
    const settled = settledEnd(source, end.node, end.from - from);
    return settled === source ? last : { blocks: [...last.blocks.slice(0, -1), ...blocksOf(settled, from).blocks], definitions: last.definitions };
  };
}

function readOn(last: ReadProse & { text: string }, text: string): ReadProse {
  const open = last.blocks.at(-2);
  if (open && last.definitions.size === 0 && text.startsWith(last.text)) {
    const from = lineStart(text, open.start);
    const tail = blocksOf(text.slice(from), from);
    // A definition gives earlier words their address, so all of them are read again.
    if (tail.definitions.size === 0) return { blocks: [...last.blocks.slice(0, -2), ...tail.blocks], definitions: NONE };
  }
  return blocksOf(text, 0);
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf('\n', at - 1) + 1;
}

function parse(text: string): RootContent[] {
  return fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }).children;
}

function blocksOf(text: string, from: number): ReadProse {
  const definitions = new Map<string, Definition>();
  const blocks: ProseBlock[] = [];
  for (const node of parse(text)) {
    if (node.type === 'definition') {
      definitions.set(node.identifier, node);
      continue;
    }
    const start = node.position?.start.offset ?? 0;
    blocks.push({ node, from, start: from + start, source: text.slice(start, node.position?.end.offset) });
  }
  return { blocks, definitions };
}

/** A line that says only what comes next: a dot of a list, a number, an empty box, the sign of a heading or of a quote, the first bar of a row. */
const OPENS_LINE = /(?:^|\n)[ \t>]*(?:(?:[-+]|\*|\d{1,9}[.)])(?:[ \t]+\[[ xX]?\]?)?|\d{1,9}|--|\*\*|__?|#{1,6}|>|\|)[ \t]*$/u;
/** Under a paragraph it makes a heading, but it can also begin a list or a line. */
const UNDERLINE = /\n[ \t>]*(?:-+|=+)[ \t]*$/u;
/** The end of a block of code, half written, or the beginning of one. */
const HALF_FENCE = /(?:^|\n)[ \t>]*(?:`{1,2}|~{1,2})$/u;
const FENCE_LINE = /(?:^|\n)[ \t>]*(?:[-*+]|\d{1,9}[.)])?[ \t]*(?:`{3,}|~{3,})[^\n]*$/u;

/**
 * The words of the last block with an end that reads as it will once the rest is there: a mark that is open is closed, and what
 * can still become several things waits. So no star, bar or bracket shows for a moment, and no line changes into something else.
 */
function settledEnd(source: string, block: Nodes, offset = 0): string {
  const leaf = lastLeaf(block);
  if (leaf.type === 'code') {
    // Its box comes with its first line.
    if (!leaf.value && FENCE_LINE.test(source) && source.trim() !== '') return source.replace(FENCE_LINE, '');
    return /(?:^|\n)[ \t]*(?:`{1,2}|~{1,2})$/u.test(leaf.value) ? source.replace(HALF_FENCE, '') : source;
  }
  if (leaf.type === 'html' || leaf.type === 'thematicBreak') return source;
  const shorter = [UNDERLINE, OPENS_LINE, HALF_FENCE].reduce((text, half) => text.replace(half, ''), source);
  if (shorter !== source) {
    const rest = parse(shorter).at(-1);
    return rest ? settledEnd(shorter, rest) : '';
  }
  if (block.type === 'paragraph' || leaf.type === 'paragraph') {
    const table = settledTable(source);
    if (table !== undefined) return table;
  }
  const from = leaf.type === 'tableCell' ? Math.max(source.lastIndexOf('|') + 1, source.lastIndexOf('\n') + 1) : offset + (leaf.position?.start.offset ?? 0);
  return source.slice(0, from) + settledWords(source.slice(from));
}

function lastLeaf(node: Nodes): Nodes {
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell' || !('children' in node)) return node;
  const last = node.children.at(-1);
  return last ? lastLeaf(last as Nodes) : node;
}

/** The first line of a table stands as its head as soon as it is whole. Until then it waits: nothing else begins with a bar. */
function settledTable(source: string): string | undefined {
  const match = /(^|\n)([ \t]*\|[^\n]*)(\n[ \t:|-]*)?$/u.exec(source);
  if (!match) return undefined;
  const before = source.slice(0, match.index);
  if (match[3] === undefined) return before && settledWords(before);
  const columns = match[2]!.trim().replace(/^\||\|$/gu, '').split(/(?<!\\)\|/u).length;
  return `${before}${match[1]}${match[2]}\n${'|---'.repeat(columns)}|`;
}

/** Before a mark that opens stands a space, a sign that opens too, or nothing, so a path such as `src/**` opens none. */
const OPEN_MARK = /(?<=^|[\s([{"'“‘—–|>-])[*_~]+(?![\s*_~]|$)/gu;
/** An open link or picture at the end, as far as it goes: its words, then its address. Not a place in a list, such as `a[0]`. */
const OPEN_LINK = /(?<![\p{L}\p{N}\])])!?\[((?:[^[\]\\]|\\.)*)(?:\](?:\([^)]*)?)?$/u;

/**
 * Words of one paragraph, heading or cell with each open mark closed, an open link as its words, and no mark that has nothing in
 * it yet. A mark that found its other half is a node of its own, so every mark that is left in a text is open.
 */
function settledWords(source: string): string {
  // Signs at the end can be half of a mark, one that opens or one that closes. What is open is closed below, so they can wait.
  const text = source.replace(/(?<!\\)\\$/u, '').trimEnd().replace(/(?<!\\)[*_~`]+$/u, '').trimEnd();
  const plain = textNodes(parse(text));
  const code = first(plain, text, /(?<!\\)`+/u);
  if (!code) {
    const link = OPEN_LINK.exec(text);
    if (link && plain.some(([from, to]) => from <= link.index && link.index < to)) return settledWords(text.slice(0, link.index) + link[1]);
  }
  const marks = plain.flatMap(([from, to]) => [...text.slice(0, to).matchAll(OPEN_MARK)]
    // One wave alone says "about", as in `~20 ms`.
    .filter(({ 0: mark, index }) => index >= from && mark !== '~' && (!code || index < code.index)).map(([mark]) => mark));
  return text + (code?.[0] ?? '') + [...marks.join('')].reverse().join('');
}

/** Where each text of the words stands that is no part of a code or an address. */
function textNodes(nodes: readonly Nodes[]): Array<readonly [from: number, to: number]> {
  return nodes.flatMap((node): Array<readonly [number, number]> => {
    if (node.type === 'text') return [[node.position?.start.offset ?? 0, node.position?.end.offset ?? 0]];
    return 'children' in node ? textNodes(node.children) : [];
  });
}

function first(places: ReadonlyArray<readonly [number, number]>, text: string, sign: RegExp): { 0: string; index: number } | undefined {
  for (const [from, to] of places) {
    const found = sign.exec(text.slice(from, to));
    if (found) return { 0: found[0], index: from + found.index };
  }
  return undefined;
}
