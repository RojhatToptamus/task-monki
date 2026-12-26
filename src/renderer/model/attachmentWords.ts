import { pluralize } from './formatting';
import { formatAttachmentBytes } from './taskAttachmentDraft';

const PASTED = /^Pasted text, (\d+ lines?)\.txt$/u;

/** The name of long pasted text, which says what the agent and the person want to know of it. */
export function pastedTextName(text: string): string {
  return `Pasted text, ${pluralize(text.trimEnd().split('\n').length, 'line')}.txt`;
}

/** A file's name, and what else is worth a word: how long pasted text is, or how large the file. */
export function attachmentWords(name: string, byteCount: number): { name: string; facts: string } {
  const lines = PASTED.exec(name)?.[1];
  return lines ? { name: 'Pasted text', facts: lines } : { name, facts: formatAttachmentBytes(byteCount) };
}
