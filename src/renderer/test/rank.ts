/** How much weight a step carries: the surface's one main step, or a plain one. The one place in the tests that knows how a button says it. */
export type Rank = 'lead' | 'plain';

const rankIn = (look: string | null | undefined): Rank | undefined => (look === 'main' ? 'lead' : look ? 'plain' : undefined);

export const rankOf = (button: Element) => rankIn(button.getAttribute('data-look'));

/** The rank of each button in rendered HTML, in page order. */
export const ranksIn = (html: string) => [...html.matchAll(/<button[^>]*>/gu)].map(([tag]) => rankIn(tag.match(/data-look="([^"]*)"/u)?.[1]));

/** Whether a press on a control does nothing now: another step runs, or it waits and says why. */
export const waits = (control: Element) => control.matches(':disabled, [aria-disabled="true"]');
