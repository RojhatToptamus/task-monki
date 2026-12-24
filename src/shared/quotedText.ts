/**
 * Someone else's words in a message to the agent: a request the driver passed on. Every line
 * is quoted, so none can stand outside the quote and read as the sender's own instruction.
 */
export function quotedLines(text: string): string[] {
  return plainText(text).split('\n').map((line) => (line ? `> ${line}` : '>'));
}

/** Text without carriage returns or control characters other than newlines and tabs. */
export function plainText(text: string): string {
  return text.replace(/\r\n?/gu, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/gu, '').trim();
}
