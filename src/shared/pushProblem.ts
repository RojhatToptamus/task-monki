/** What the person reads of a push that failed or is not clear. */
export interface PushProblem {
  /** One sentence. The title beside it says that the push failed. */
  said: string;
  /** Git's own words behind it, for Details. */
  output?: string;
  /** It may have arrived. */
  unclear?: true;
}

const UNCLEAR = 'It is not clear whether the last push arrived';

/** Reads a publication's stored error, which is a sentence of Task Monki's or what a Git command printed. */
export function pushProblem(error: string): PushProblem {
  if (/^(?:Command (?:failed|timed out|was aborted)|spawn )/u.test(error)) return { said: 'Push again, or see what Git said.', output: error };
  if (error.startsWith(`${UNCLEAR}: `)) return { said: `${UNCLEAR}. Push again to find out.`, output: error.slice(UNCLEAR.length + 2), unclear: true };
  return { said: error };
}

/** The same where no title stands beside it, as in a dialog. */
export function pushFailure({ said, output, unclear }: PushProblem): string {
  return output && !unclear ? `The push failed. ${said}` : said;
}
