import { pieces } from '../../parts/piece';

const LINES = 'p, li, pre, td, th, h3, h4';

interface ChosenLine {
  element: Element;
  text: string;
}

/**
 * What the person selected in one answer, as markdown that reads well as a quote; nothing where the selection holds other words too,
 * such as their own message or a second answer.
 */
export function chosenPart(thread: Element | null, selection = window.getSelection()): { text: string; range: Range; answer: Element } | undefined {
  if (!thread || !selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  const lines: ChosenLine[] = [];
  let answer: Element | undefined;
  for (const node of textsOf(range)) {
    const text = node.data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : undefined);
    const parent = node.parentElement!;
    if (!text.trim() && !parent.closest('pre') || parent.closest(`${pieces('unseen')}, [hidden]`)) continue;
    const own = parent.closest(pieces('prose'));
    // A quote in the person's own message is drawn as an answer is, and is none.
    if (!own || !thread.contains(own) || own.closest(pieces('text-line')) || (answer && own !== answer)) return undefined;
    answer = own;
    const line = parent.closest(LINES) ?? own;
    // An item of several paragraphs is one item.
    const element = line.matches('p') && line.parentElement?.matches('li') ? line.parentElement : line;
    const last = lines.at(-1);
    if (last?.element === element) last.text += text;
    else lines.push({ element, text });
  }
  const text = quotable(lines);
  return text && answer ? { text, range, answer } : undefined;
}

/** Where the words of a range are drawn, line by line. The range itself also names the whole cells and blocks around them, with their empty room. */
export function linesOf(range: Range): DOMRect[] {
  return textsOf(range).flatMap((node) => {
    const words = document.createRange();
    words.setStart(node, node === range.startContainer ? range.startOffset : 0);
    words.setEnd(node, node === range.endContainer ? range.endOffset : node.length);
    return [...words.getClientRects()].filter((line) => line.width > 0 && line.height > 0);
  });
}

function textsOf(range: Range): Text[] {
  const root = range.commonAncestorContainer;
  if (root instanceof Text) return [root];
  const texts: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (range.intersectsNode(walker.currentNode)) texts.push(walker.currentNode as Text);
  return texts;
}

/** One line is its words alone. Several keep what makes them readable: the marks of a list, the cells of a row side by side, a block of code. */
function quotable(lines: readonly ChosenLine[]): string {
  const blocks: Array<{ kind: 'words' | 'item' | 'row'; element: Element; text: string; cells?: number }> = [];
  for (const { element, text } of lines) {
    const row = element.closest('tr');
    const last = blocks.at(-1);
    if (row && last?.element === row) {
      last.text = `${last.text.replace(/\.$/u, '')}${last.cells === 1 ? ': ' : '; '}${plain(text)}`;
      last.cells! += 1;
    } else if (row) blocks.push({ kind: 'row', element: row, text: plain(text), cells: 1 });
    else if (element.matches('pre')) blocks.push({ kind: 'words', element, text: code(text) });
    else blocks.push({ kind: element.matches('li') ? 'item' : 'words', element, text: plain(text) });
  }
  const [only, ...others] = blocks;
  if (only && !others.length) return only.text;
  return blocks.reduce((whole, { kind, element, text }, at) => {
    const marked = kind === 'item' ? `${mark(element)}${text}` : kind === 'row' ? `- ${text}` : text;
    return at === 0 ? marked : `${whole}${kind !== 'words' && kind === blocks[at - 1]!.kind ? '\n' : '\n\n'}${marked}`;
  }, '');
}

const plain = (text: string) => text.replace(/\s+/gu, ' ').trim();

function code(text: string): string {
  // An empty line is drawn with a space in it.
  const whole = text.replace(/^[ \t]+$/gmu, '').replace(/^\n+|\s+$/gu, '');
  if (!whole.includes('\n')) return `\`${whole.trim()}\``;
  const fence = '`'.repeat(Math.max(3, ...[...whole.matchAll(/`+/gu)].map(([run]) => run.length + 1)));
  return `${fence}\n${whole}\n${fence}`;
}

/** The mark of an item as it stands in its list, one step in for each list around it. */
function mark(item: Element): string {
  const list = item.parentElement!;
  let depth = 0;
  for (let outer = list.closest('li'); outer; outer = outer.parentElement?.closest('li') ?? null) depth += 1;
  const number = list instanceof HTMLOListElement ? `${(list.start || 1) + [...list.children].indexOf(item)}.` : '-';
  return `${'   '.repeat(depth)}${number} `;
}
