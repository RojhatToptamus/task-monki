/**
 * How much weight a step carries: the page's one lead, a plain one, or a quiet one. The one place in the tests that knows
 * how a button says it.
 */
export type Rank = 'lead' | 'plain' | 'quiet';

const rankIn = (words: string): Rank | undefined =>
  /primary-button/u.test(words) ? 'lead' : /outline-button/u.test(words) ? 'plain' : /ghost-button|link-button/u.test(words) ? 'quiet' : undefined;

export const rankOf = (button: Element) => rankIn(button.className);

/** The rank of each button in rendered HTML, in page order. */
export const ranksIn = (html: string) => [...html.matchAll(/<button[^>]*class="([^"]*)"/gu)].map((match) => rankIn(match[1]!));
