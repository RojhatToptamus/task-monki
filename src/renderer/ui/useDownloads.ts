import { useContext, useSyncExternalStore } from 'react';
import type { ProgramDownloadStates } from '../../shared/programs';
import { downloadsStore, type DownloadsStore } from '../api/downloads';
import { HostContext } from './hostContext';

const NONE: ProgramDownloadStates = {};
const nothing = () => () => undefined;

/** What the page's host still downloads, and its store; undefined where the page has no host of its own. */
export function useDownloads(): { states: ProgramDownloadStates; store: DownloadsStore } | undefined {
  const host = useContext(HostContext);
  const store = host ? downloadsStore(host) : undefined;
  const read = store ? store.state : () => NONE;
  const states = useSyncExternalStore(store ? store.subscribe : nothing, read, read);
  return store ? { states, store } : undefined;
}
