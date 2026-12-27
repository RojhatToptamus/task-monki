/**
 * Someone else's words in a message to the agent: a request the driver passed on. Every line
 * is quoted, so none can stand outside the quote and read as the sender's own instruction.
 */
export function quotedLines(text: string): string[] {
  return plainText(text).split('\n').map((line) => (line ? `> ${line}` : '>'));
}

/** What a person wrote, part by part: their own words, and what they quote, without its marks. */
export interface SaidPart {
  quoted: boolean;
  text: string;
}

/** The parts of a message in their order. Lines that begin with "> " are a quote, as `quotedLines` and `quotedAnswer` write them. */
export function saidParts(text: string): SaidPart[] {
  const parts: { quoted: boolean; lines: string[] }[] = [];
  for (const line of text.split('\n')) {
    const quoted = /^>(?: |$)/u.test(line);
    const last = parts.at(-1);
    if (last?.quoted === quoted) last.lines.push(line);
    else parts.push({ quoted, lines: [line] });
  }
  return parts
    .map(({ quoted, lines }) => ({ quoted, text: (quoted ? lines.map((line) => line.slice(2)) : lines).join('\n').replace(/^\n+|\s+$/gu, '') }))
    .filter((part) => part.text);
}

/** What the person wrote themself, or what they quote where they wrote nothing else. */
export function ownWords(text: string): string {
  const parts = saidParts(text);
  const own = parts.filter((part) => !part.quoted);
  return (own.length ? own : parts).map((part) => part.text).join('\n');
}

/**
 * Words without their marks of markdown, for a place that shows plain text: code, bold, slanted words, links and headings.
 * What only looks like a mark stays, such as `src/**` or `snake_case`, and so does everything inside code.
 */
export function withoutMarks(text: string): string {
  const codes: string[] = [];
  const plain = text.replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gmu, '').replace(/^[ \t]*#{1,6}[ \t]+/gmu, '')
    .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/gsu, (_code, _mark, inside: string) => `\uE000${codes.push(inside.trim()) - 1}\uE000`)
    .replace(/(?<![\p{L}\p{N}\])])!?\[([^[\]\n]+)\]\([^()\s]+(?:\([^()\s]*\)[^()\s]*)*\)/gu, '$1')
    .replace(/(?<![\p{L}\p{N}/*])(\*{1,3})(?=[^\s*/.])([^*\n]+?)(?<=[^\s*/])\1(?![\p{L}\p{N}/*])/gu, '$2')
    .replace(/\uE000(\d+)\uE000/gu, (_place, code: string) => codes[Number(code)] ?? '');
  return plain.trim() ? plain : text;
}

/** Text without carriage returns or control characters other than newlines and tabs. */
export function plainText(text: string): string {
  return text.replace(/\r\n?/gu, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/gu, '').trim();
}
