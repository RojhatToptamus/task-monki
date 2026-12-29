/** Why something of a folder stays out of its first commit. */
export type LeftOutWhy = 'SECRET' | 'MADE_AGAIN' | 'LARGE' | 'REPOSITORY';

/** What a folder that has no history yet would put into its first commit. Nothing is made by asking. */
export interface FolderPlan {
  /** REPOSITORY: it has a history, and nothing has to be done. */
  kind: 'NO_GIT' | 'NO_COMMIT' | 'REPOSITORY';
  /** Its whole path. */
  folder: string;
  /** How many files go in, and where they are at its top: `files` counts those of a folder. */
  files: number;
  top: Array<{ name: string; folder?: true; files: number }>;
  leftOut: Array<{ path: string; why: LeftOutWhy }>;
  /** Files that seem to hold a password or a key. They stay out unless the person puts them in. */
  doubtful: string[];
}

export interface SetUpGitRequest {
  path: string;
  /** Names at its top that the person takes out as well. */
  leaveOut: string[];
  /** Of `FolderPlan.doubtful`: those that the person looked at and puts in. */
  putIn: string[];
}
