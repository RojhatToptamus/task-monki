/** What this computer still has to download before an agent, or Design, runs here. */
export interface ProgramDownload {
  /** The size of the download. */
  bytes: number;
  /** The free space it needs, its unpacked files included. */
  diskBytes: number;
  /** How far it is, while it runs. */
  percent?: number;
  /** Why the last one ended without its programs. */
  error?: 'FAILED' | 'DISK_FULL';
}

/** What each agent, by its runtime's id, and Design still download; one that has everything is absent. */
export type ProgramDownloadStates = Readonly<Record<string, ProgramDownload>>;

/** Design's own browser, among what downloads. */
export const DESIGN_BROWSER = 'design-browser';

export interface ProgramDownloadRequest {
  id: string;
}

/** A size as a person reads it: "148 MB". */
export function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

/** What a download of `name` says of itself: its size, how far it is, or why the last one ended. */
export function downloadWords(name: string, download: ProgramDownload): string {
  if (download.percent !== undefined) return `Downloading ${name}, ${download.percent}%`;
  if (download.error === 'DISK_FULL') return `${name} needs ${megabytes(download.diskBytes)} of free space.`;
  if (download.error) return `${name} could not be downloaded.`;
  return `Downloads ${megabytes(download.bytes)}`;
}
