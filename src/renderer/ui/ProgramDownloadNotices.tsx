import { useSyncExternalStore } from 'react';
import type { AgentRuntimeState } from '../../shared/contracts';
import { DESIGN_BROWSER, downloadWords } from '../../shared/programs';
import type { DownloadsStore } from '../api/downloads';
import { RailDownload } from './SoftwareUpdateNotice';

/** The downloads under way, in the rail: a turn can wait for one from any page. It reads them itself, so a step of one renders nothing else. */
export function ProgramDownloadNotices({ store, runtimes }: { store: DownloadsStore; runtimes: readonly AgentRuntimeState[] }) {
  const downloads = useSyncExternalStore(store.subscribe, store.state);
  return Object.entries(downloads).map(([id, download]) => {
    if (download.percent === undefined) return null;
    const name = id === DESIGN_BROWSER ? 'Design\'s browser' : runtimes.find((runtime) => runtime.preflight.runtime.id === id)?.preflight.runtime.displayName ?? 'Agent';
    return <RailDownload key={id} label={downloadWords(name, download)} progressLabel={`${name} download progress`} percent={download.percent} />;
  });
}
