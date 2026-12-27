/** Words as a branch or a folder says them: a letter keeps its place without its accent, and no word is cut unless it stands alone. */
export function pathWords(text: string, limit = 40): string {
  const words = text
    .toLowerCase()
    .replace(/ı/gu, 'i')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (words.length <= limit) return words;
  const cut = words.lastIndexOf('-', limit);
  return words.slice(0, cut > 0 ? cut : limit);
}
