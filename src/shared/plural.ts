/** "file" or "files", for a count. */
export function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}

/** "1 file" or "3 files". */
export function pluralize(count: number, word: string): string {
  return `${count} ${plural(count, word)}`;
}
