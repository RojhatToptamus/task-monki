import { createContext, Fragment, memo, useContext, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { Definition, List, Nodes, Root, RootContent, Table } from 'mdast';
import { codeLanguagePath, fileReference, type FileReference } from '../model/chat/markdownLinks';
import { Tooltip } from './Tooltip';
import { useSyntaxLines } from './useSyntaxLines';

/** Opens a file that an answer names, in the chat's own folder; absent where a message has no files to open. */
export const MarkdownFiles = createContext<((file: FileReference) => void) | undefined>(undefined);

/** Parsed again only when its text changes: threads and conversations render it for every message. */
export const MessageMarkdown = memo(function MessageMarkdown({ text }: { text: string }) {
  const { blocks, definitions } = useMemo(() => parse(text), [text]);
  return (
    <div className="tm-message-markdown">
      {blocks.map((block) => <Block key={block.start} source={block.source} node={block.node} definitions={definitions} />)}
    </div>
  );
});

type Definitions = ReadonlyMap<string, Definition>;

interface ParsedBlock {
  node: RootContent;
  start: number;
  source: string;
}

function parse(text: string): { blocks: ParsedBlock[]; definitions: Definitions } {
  const root: Root = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const definitions = new Map<string, Definition>();
  const blocks: ParsedBlock[] = [];
  for (const node of root.children) {
    if (node.type === 'definition') {
      definitions.set(node.identifier, node);
      continue;
    }
    const start = node.position?.start.offset ?? 0;
    blocks.push({ node, start, source: text.slice(start, node.position?.end.offset) });
  }
  return { blocks, definitions };
}

/** One block, drawn again only when its own words changed: while an answer streams in, the finished blocks above stay as they are. */
const Block = memo(function Block({ node, definitions }: { node: RootContent; source: string; definitions: Definitions }) {
  return <>{render(node, definitions)}</>;
}, (previous, next) => previous.source === next.source && sameDefinitions(previous.definitions, next.definitions));

function sameDefinitions(left: Definitions, right: Definitions): boolean {
  return left.size === right.size && [...left].every(([key, value]) => right.get(key)?.url === value.url);
}

function children(node: { children: readonly Nodes[] }, definitions: Definitions): ReactNode {
  return node.children.map((child, index) => <Fragment key={index}>{render(child, definitions)}</Fragment>);
}

function render(node: Nodes, definitions: Definitions): ReactNode {
  switch (node.type) {
    case 'paragraph': return <p>{children(node, definitions)}</p>;
    case 'heading': return node.depth <= 2 ? <h3>{children(node, definitions)}</h3> : <h4>{children(node, definitions)}</h4>;
    case 'text': return node.value;
    case 'strong': return <strong>{children(node, definitions)}</strong>;
    case 'emphasis': return <em>{children(node, definitions)}</em>;
    case 'delete': return <del>{children(node, definitions)}</del>;
    case 'break': return <br />;
    case 'thematicBreak': return <hr />;
    case 'blockquote': return <blockquote>{children(node, definitions)}</blockquote>;
    case 'inlineCode': return <InlineCode value={node.value} />;
    case 'code': return <CodeBlock value={node.value} language={node.lang ?? undefined} />;
    case 'list': return <MarkdownList node={node} definitions={definitions} />;
    case 'table': return <MarkdownTable node={node} definitions={definitions} />;
    case 'link': return <MarkdownLink url={node.url}>{children(node, definitions)}</MarkdownLink>;
    case 'linkReference': {
      const target = definitions.get(node.identifier);
      return target ? <MarkdownLink url={target.url}>{children(node, definitions)}</MarkdownLink> : <>{children(node, definitions)}</>;
    }
    // A picture is never loaded from an answer: its address would tell someone else that it was read.
    case 'image': return <MarkdownLink url={node.url}>{node.alt || node.url}</MarkdownLink>;
    case 'imageReference': {
      const target = definitions.get(node.identifier);
      return target ? <MarkdownLink url={target.url}>{node.alt || target.url}</MarkdownLink> : node.alt ?? null;
    }
    // HTML in an answer is text, as the agent wrote it.
    case 'html': return node.value;
    default: return 'children' in node ? children(node as { children: readonly Nodes[] }, definitions) : null;
  }
}

function MarkdownList({ node, definitions }: { node: List; definitions: Definitions }) {
  const items = node.children.map((item, index) => (
    <li key={index} data-task={typeof item.checked === 'boolean' ? (item.checked ? 'done' : 'open') : undefined}>
      {typeof item.checked === 'boolean'
        ? <span className="tm-message-markdown__box" role="img" aria-label={item.checked ? 'Done' : 'Open'}>{item.checked ? <Check size={11} aria-hidden="true" /> : null}</span>
        : null}
      {/* A short item reads as one line; only an item of several blocks keeps its paragraphs. */}
      {item.children.map((child, at) => (
        <Fragment key={at}>{child.type === 'paragraph' && !node.spread && !item.spread ? children(child, definitions) : render(child, definitions)}</Fragment>
      ))}
    </li>
  ));
  return node.ordered ? <ol start={node.start ?? undefined}>{items}</ol> : <ul>{items}</ul>;
}

/** A wide table scrolls inside its own frame rather than widening the message. */
function MarkdownTable({ node, definitions }: { node: Table; definitions: Definitions }) {
  const [header, ...rows] = node.children;
  const align = (index: number) => node.align?.[index] ?? undefined;
  return (
    <div className="tm-message-markdown__table" tabIndex={0} role="group" aria-label="Table">
      <table>
        {header ? <thead><tr>{header.children.map((cell, index) => <th key={index} align={align(index)}>{children(cell, definitions)}</th>)}</tr></thead> : null}
        <tbody>{rows.map((row, at) => (
          <tr key={at}>{row.children.map((cell, index) => <td key={index} align={align(index)}>{children(cell, definitions)}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function InlineCode({ value }: { value: string }) {
  const file = fileReference(value);
  return file ? <FileLink file={file}>{value}</FileLink> : <code>{value}</code>;
}

function MarkdownLink({ url, children: words }: { url: string; children: ReactNode }) {
  if (isSafeLink(url)) return <a href={url} target="_blank" rel="noreferrer">{words}</a>;
  const file = fileReference(url);
  return file ? <FileLink file={file}>{words}</FileLink> : <>{words}</>;
}

function FileLink({ file, children: words }: { file: FileReference; children: ReactNode }) {
  const open = useContext(MarkdownFiles);
  if (!open) return <code>{words}</code>;
  return (
    <Tooltip label="Open the file">
      <button type="button" className="tm-message-markdown__path" onClick={() => open(file)}>{words}</button>
    </Tooltip>
  );
}

function CodeBlock({ value, language }: { value: string; language?: string }) {
  const lines = useMemo(() => value.split('\n'), [value]);
  const tokens = useSyntaxLines(codeLanguagePath(language), lines);
  return (
    <div className="tm-message-markdown__code">
      <pre tabIndex={0} role="group" aria-label="Code"><code>{lines.map((line, index) => (
        <Fragment key={index}>{index ? '\n' : ''}{colored(line, tokens?.[index])}</Fragment>
      ))}</code></pre>
      <CopyButton text={value} label="Copy code" />
    </div>
  );
}

function colored(line: string, tokens: readonly { from: number; to: number; kind: string }[] | undefined): ReactNode {
  if (!tokens?.length) return line;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const token of tokens) {
    if (token.from > at) parts.push(line.slice(at, token.from));
    parts.push(<span key={token.from} className={`tm-syntax-${token.kind}`}>{line.slice(token.from, token.to)}</span>);
    at = token.to;
  }
  if (at < line.length) parts.push(line.slice(at));
  return parts;
}

/** Copies text and shows that it did for a moment, at the same place. */
export function CopyButton({ text, label, className = '' }: { text: string | (() => string | Promise<string>); label: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === 'string' ? text : await text());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Tooltip label={copied ? 'Copied' : label}>
      <button type="button" className={`tm-icon-button ${className}`.trim()} aria-label={copied ? 'Copied' : label} onClick={() => void copy()}>
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      </button>
    </Tooltip>
  );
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
