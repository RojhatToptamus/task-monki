const MINUTE = 60_000;

/** So often a Git host is asked again whether something moved there: each minute at first, and seldom later. `since`: how long ago it went there. `runs`: checks run for it. */
export const askHostEvery = (since: number, runs: boolean): number => (since < 10 * MINUTE && runs ? MINUTE : runs ? 3 * MINUTE : 15 * MINUTE);
