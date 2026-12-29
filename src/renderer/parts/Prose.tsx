import { createContext, Fragment, memo, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { List, Nodes, RootContent, Table } from 'mdast';
import { Icon } from './Icon';
import { codeLanguagePath, fileReference, type FileReference } from '../model/chat/markdownLinks';
import { proseReader, type Definitions } from '../model/chat/proseBlocks';
import { LONG_WORD, tableColumns } from '../model/chat/tableColumns';
import { keepSame } from '../model/keepSame';
import type { TokenLine } from '../model/syntaxHighlight';
import { Code, SyntaxCode } from './Code';
import { piece } from './piece';
import { Tooltip } from './Tooltip';
import { useScrollStop } from './useScrollStop';
import { useSyntaxLines } from './useSyntaxLines';

/** Opens a file that an answer names, in the chat's own folder; absent where a message has no files to open. */
export const MarkdownFiles = createContext<((file: FileReference) => void) | undefined>(undefined);

/** What the app itself made a link of in an answer. Its address is `#ref-` and its place in this list. */
export interface ProseReference { tip?: string | undefined; onPress(): void }
const References = createContext<readonly ProseReference[] | undefined>(undefined);

/**
 * Words in markdown, as an agent writes them, as large as their place reads. They are read again only when they change, because a
 * thread draws them for every message. `unfinished`: their end is still written or never came, so it is shown as it will read.
 */
export const Prose = memo(function Prose({ text, unfinished = false, references }: { text: string; unfinished?: boolean; references?: readonly ProseReference[] }) {
  const [read] = useState(proseReader);
  // Once written here, it stays drawn the same way, so its end changes nothing that a person selected.
  const [grows, setGrows] = useState(unfinished);
  if (unfinished && !grows) setGrows(true);
  const { blocks, definitions } = useMemo(() => read(text, unfinished), [read, text, unfinished]);
  return (
    <div className="p-prose" {...piece('prose')}>
      <References.Provider value={references}>{blocks.map((block) => <Block key={block.start} source={block.source} node={block.node} definitions={definitions} grows={grows} />)}</References.Provider>
    </div>
  );
});

/** What all of a block is drawn with. */
interface Drawing {
  definitions: Definitions;
  /** More words come while it is on the page. */
  grows: boolean;
}

/** One block, drawn again only when its own words changed: while an answer streams in, the finished blocks above stay as they are. */
const Block = memo(function Block({ node, definitions, grows }: { node: RootContent; source: string } & Drawing) {
  return <>{render(node, { definitions, grows })}</>;
}, (previous, next) => previous.source === next.source && previous.grows === next.grows && sameDefinitions(previous.definitions, next.definitions));

function sameDefinitions(left: Definitions, right: Definitions): boolean {
  return left.size === right.size && [...left].every(([key, value]) => right.get(key)?.url === value.url);
}

function children(node: { children: readonly Nodes[] }, drawing: Drawing): ReactNode {
  return node.children.map((child, index) => <Fragment key={index}>{render(child, drawing)}</Fragment>);
}

function render(node: Nodes, drawing: Drawing): ReactNode {
  switch (node.type) {
    case 'paragraph': return <p>{children(node, drawing)}</p>;
    case 'heading': return node.depth <= 2 ? <h3>{children(node, drawing)}</h3> : <h4>{children(node, drawing)}</h4>;
    case 'text': return drawing.grows ? <Words>{node.value}</Words> : node.value;
    case 'strong': return <strong>{children(node, drawing)}</strong>;
    case 'emphasis': return <em>{children(node, drawing)}</em>;
    case 'delete': return <del>{children(node, drawing)}</del>;
    case 'break': return <br />;
    case 'thematicBreak': return <hr />;
    case 'blockquote': return <blockquote>{children(node, drawing)}</blockquote>;
    case 'inlineCode': return <InlineCode value={node.value} />;
    case 'code': return <CodeBlock value={node.value} language={node.lang ?? undefined} />;
    case 'list': return <MarkdownList node={node} drawing={drawing} />;
    case 'table': return <MarkdownTable node={node} drawing={drawing} />;
    case 'link': return <MarkdownLink url={node.url}>{children(node, drawing)}</MarkdownLink>;
    case 'linkReference': {
      const target = drawing.definitions.get(node.identifier);
      return target ? <MarkdownLink url={target.url}>{children(node, drawing)}</MarkdownLink> : <>{children(node, drawing)}</>;
    }
    // A picture is never loaded from an answer: its address would tell someone else that it was read.
    case 'image': return <MarkdownLink url={node.url}>{node.alt || node.url}</MarkdownLink>;
    case 'imageReference': {
      const target = drawing.definitions.get(node.identifier);
      return target ? <MarkdownLink url={target.url}>{node.alt || target.url}</MarkdownLink> : node.alt ?? null;
    }
    // HTML in an answer is text, as the agent wrote it.
    case 'html': return node.value;
    default: return 'children' in node ? children(node as { children: readonly Nodes[] }, drawing) : null;
  }
}

/** Words that grow. What comes is added to the text that stands there, because a new text would take a person's selection away. */
function Words({ children: words }: { children: string }) {
  const [first] = useState(words);
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const text = box.current!.firstChild as Text;
    if (words.startsWith(text.data)) text.appendData(words.slice(text.length));
    else text.data = words;
  }, [words]);
  return <span ref={box}>{first}</span>;
}

function MarkdownList({ node, drawing }: { node: List; drawing: Drawing }) {
  const items = node.children.map((item, index) => (
    <li key={index} data-task={typeof item.checked === 'boolean' ? (item.checked ? 'done' : 'open') : undefined}>
      {typeof item.checked === 'boolean'
        ? <span className="p-prose__box" role="img" aria-label={item.checked ? 'Done' : 'Open'}>{item.checked ? <Icon name="check" size={13} /> : null}</span>
        : null}
      {/* A short item reads as one line; only an item of several blocks keeps its paragraphs. */}
      {item.children.map((child, at) => (
        <Fragment key={at}>{child.type === 'paragraph' && !node.spread && !item.spread ? children(child, drawing) : render(child, drawing)}</Fragment>
      ))}
    </li>
  ));
  return node.ordered ? <ol start={node.start ?? undefined}>{items}</ol> : <ul>{items}</ul>;
}

/** Its columns are as wide as their words need, and long cells read on several lines. A table of many columns scrolls inside its own frame rather than widening the message. */
function MarkdownTable({ node, drawing }: { node: Table; drawing: Drawing }) {
  const [header, ...rows] = node.children;
  const columns = tableColumns(node, drawing.grows);
  const box = useRef<HTMLDivElement>(null);
  const stop = useScrollStop(box);
  return (
    <div ref={box} className="p-prose__table" {...stop} role="group" aria-label="Table">
      <table>
        <colgroup>{columns.map(({ width }, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
        {header ? <thead><tr>{header.children.map((cell, index) => <th key={index} align={columns[index]?.align}>{children(cell, drawing)}</th>)}</tr></thead> : null}
        <tbody>{rows.map((row, at) => (
          <tr key={at}>{columns.map(({ align }, index) => <td key={index} align={align}>{row.children[index] ? children(row.children[index], drawing) : null}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Code with a word that may break in a table. Any other makes room for itself there. */
function isLong(code: string): '' | undefined {
  return code.split(/\s+/u).some((word) => word.length > LONG_WORD) ? '' : undefined;
}

function InlineCode({ value }: { value: string }) {
  const file = fileReference(value);
  return file ? <FileLink file={file}>{value}</FileLink> : <code data-long={isLong(value)}>{value}</code>;
}

function MarkdownLink({ url, children: words }: { url: string; children: ReactNode }) {
  const reference = useContext(References)?.[Number(/^#ref-(\d+)$/u.exec(url)?.[1] ?? Number.NaN)];
  if (reference) {
    const link = <button type="button" className="p-prose__ref" onClick={reference.onPress}>{words}</button>;
    return reference.tip ? <Tooltip label={reference.tip}>{link}</Tooltip> : link;
  }
  if (isSafeLink(url)) return <a href={url} target="_blank" rel="noreferrer">{words}</a>;
  const file = fileReference(url);
  return file ? <FileLink file={file}>{words}</FileLink> : <>{words}</>;
}

function FileLink({ file, children: words }: { file: FileReference; children: ReactNode }) {
  const open = useContext(MarkdownFiles);
  const long = typeof words === 'string' ? isLong(words) : undefined;
  if (!open) return <code data-long={long}>{words}</code>;
  return (
    <Tooltip label="Open the file">
      <button type="button" className="p-prose__path" data-long={long} onClick={() => open(file)}>{words}</button>
    </Tooltip>
  );
}

function CodeBlock({ value, language }: { value: string; language?: string }) {
  const lines = useMemo(() => value.split('\n'), [value]);
  const tokens = useKeptColors(useSyntaxLines(codeLanguagePath(language), lines), lines);
  return (
    <Code whole label="Code" copies={value}>{lines.map((line, index) => (
      <Fragment key={index}>{index ? '\n' : ''}<SyntaxCode text={line} tokens={tokens?.[index]} /></Fragment>
    ))}</Code>
  );
}

/** The colors of a block that grows: a line keeps the ones it has until the new ones are read. */
function useKeptColors(read: readonly TokenLine[] | undefined, lines: readonly string[]): readonly (TokenLine | undefined)[] | undefined {
  const kept = useRef<{ lines: readonly string[]; tokens: readonly TokenLine[] }>(undefined);
  return useMemo(() => {
    const last = kept.current;
    if (!read) return last && lines.map((line, index) => (line.startsWith(last.lines[index] ?? '\n') ? last.tokens[index] : undefined));
    const tokens = keepSame(last?.tokens, read);
    kept.current = { lines, tokens };
    return tokens;
  }, [read, lines]);
}

function isSafeLink(value: string): boolean {
  try {
    const url = new URL(value);
    // Match the Electron shell's external-link policy exactly. Renderer links
    // must never advertise a destination that the hardened window will deny.
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
