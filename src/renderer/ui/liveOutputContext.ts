import { createContext, useContext } from 'react';
import { NO_LIVE_OUTPUT, type LiveOutput } from '../model/liveOutput';

/** The agent's words streamed since the page's last read, for the turns that show them. */
export const LiveOutputContext = createContext<LiveOutput>(NO_LIVE_OUTPUT);

export function useLiveOutput(): LiveOutput {
  return useContext(LiveOutputContext);
}
