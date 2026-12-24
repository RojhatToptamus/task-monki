import { command, none, object, query } from './spec';
import type { ProgramDownloadRequest, ProgramDownloadStates } from '../../programs';

/** What this computer downloads before an agent, or Design, runs here. `download.updated` says when one changes. */
export const PROGRAMS_OPERATIONS = {
  listProgramDownloads: query<void, ProgramDownloadStates>({ parse: none }),
  /** Starts a download, or goes on with one that was stopped; `download.updated` says how it goes. */
  startProgramDownload: command<ProgramDownloadRequest, void>({ parse: object('the request') }),
  cancelProgramDownload: command<ProgramDownloadRequest, void>({ parse: object('the request') })
} as const;
