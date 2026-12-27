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

/** Text without carriage returns or control characters other than newlines and tabs. */
export function plainText(text: string): string {
  return text.replace(/\r\n?/gu, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/gu, '').trim();
}
