import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { LiveWords, type LiveOutput } from '../model/liveOutput';

/** The words the open task's turns stream. The value stays the same while they come: whoever shows them follows it. */
export const LiveOutputContext = createContext(new LiveWords());

/** What the open task's turns streamed since the last read, as it comes. */
export function useLiveOutput(): LiveOutput {
  const words = useContext(LiveOutputContext);
  const [shown, setShown] = useState({ words, output: words.output });
  useLayoutEffect(() => {
    const show = (output: LiveOutput) => setShown((before) => (before.words === words && before.output === output ? before : { words, output }));
    // What came between the first draw and now.
    show(words.output);
    return words.follow(show);
  }, [words]);
  return shown.words === words ? shown.output : words.output;
}
