/** This computer's host id, wherever the page or the canvas names a host. */
export const LOCAL_HOST_ID = 'local';

/**
 * This computer's host in Electron's utility process and main: what main tells it at its start,
 * from `app` and the process main runs as. Paths that only Electron knows come from here; the host
 * resolves the rest from them.
 */
export interface DesktopHostConfiguration {
  userDataDir: string;
  appVersion: string;
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
  /** Main's own binary, which runs every owned child as Node (`ELECTRON_RUN_AS_NODE=1`), never the helper. */
  mainExecutable: string;
  defaultRepositoryPath: string;
  providerRuntimeCwd: string;
  /** The development seed's profile: providers stay off. */
  agentsDisabledReason?: string;
  /** Design's canvas exists where main can show it: macOS. */
  designCanvas: boolean;
  /** Each Git host's API, which the host calls with what main lends: its own, or a stand-in's in development. */
  gitHostApiUrls: Record<import('../remoteWork').RemoteProvider, string>;
  /** The person chose to start fresh: data that an older version saved is moved aside, and never deleted. */
  setAsideOlderData?: true;
}

/**
 * What the host asks main to lend for one Git host operation: a token for that operation on
 * one repository of one host, which main holds the person's link for. A typed message of its own,
 * as keys' are, so no other message carries a token.
 */
export interface GitHostLendRequest {
  provider: import('../remoteWork').RemoteProvider;
  repository: { owner: string; name: string };
  operation: import('../gitHost').GitHostOperation;
}

/** A loan: the token, and where Git may send it. */
export interface GitHostLoan {
  token: string;
  urls: string[];
  /** The account the link signed in as, whose role on a repository the merge dialog reads. */
  login?: string;
}

/** Why main lent nothing: a condition the person acts on, or the host could not say whose the sign-in is. */
export type GitHostLoanRefusal = 'NOT_CONNECTED' | 'EXPIRED' | 'UNAVAILABLE';

/** What main asks this computer's host to do on GitHub for a server's step: one method of `stepDelivery`, in one repository. */
export interface ServerStepDelivery {
  /** As `owner/name`. */
  repository: string;
  /** How the names of the task's branches begin, where the step may open a pull request. */
  branches?: string;
  method: unknown;
  ask?: unknown;
}

/** Calls the host makes to main for what only the operating system's shell can do. */
export type NativeCall =
  | { method: 'openPath'; args: [path: string] }
  | { method: 'revealPath'; args: [path: string] }
  | { method: 'openExternal'; args: [url: string] };

/**
 * What the host asks of main's keychain for a connection's key: the key, for one launch of
 * its process; its last four characters, for the page; or its deletion, on Disconnect. A typed
 * message of its own, not a native call, so no other call carries a key.
 */
export type ConnectionKeyRequest = 'READ' | 'LAST_FOUR' | 'DELETE';

/** Why main refused a key request, in fixed words on each side: never a key or any part of one. */
export type ConnectionKeyErrorCode = 'NO_KEY' | 'KEYCHAIN_UNAVAILABLE' | 'UNREADABLE' | 'INVALID';

export type MainToHostMessage =
  /** With main's shell port. */
  | { type: 'configure'; configuration: DesktopHostConfiguration }
  /** With a renderer's port. */
  | { type: 'connect' }
  | { type: 'native-result'; id: number; ok: true; value: unknown }
  | { type: 'native-result'; id: number; ok: false; message: string }
  /** `key` answers READ, `lastFour` answers LAST_FOUR (absent where none is kept); DELETE answers neither. */
  | { type: 'connection-key-result'; id: number; ok: true; key?: string; lastFour?: string }
  | { type: 'connection-key-result'; id: number; ok: false; code: ConnectionKeyErrorCode }
  /** The person added a key through the desktop's bridge, which main now keeps: the host checks it once. */
  | { type: 'connection-key-added'; connectionId: string }
  | { type: 'git-host-loan'; id: number; ok: true; loan: GitHostLoan }
  | { type: 'git-host-loan'; id: number; ok: false; refusal: GitHostLoanRefusal }
  | { type: 'shutdown' };

/**
 * Why a host could not start. A profile in use, of another version or damaged is never restarted
 * by main, nor is any other failure before the host was ready: the window offers the step
 * that helps (Restart, Start fresh, Check for updates, Show data folder), and quitting is the system's.
 */
export type HostFailureReason = 'PROFILE_LOCKED' | 'PROFILE_OLDER_VERSION' | 'PROFILE_OTHER_VERSION' | 'PROFILE_CORRUPT' | 'PROFILE_NO_ROOM' | 'STARTUP';

/** What a host's process exits with when it could not start, for who started it and has no message from it. */
export const HOST_EXIT_CODES: Readonly<Record<HostFailureReason, number>> = {
  PROFILE_LOCKED: 64, PROFILE_OTHER_VERSION: 65, PROFILE_CORRUPT: 66, STARTUP: 67, PROFILE_OLDER_VERSION: 68, PROFILE_NO_ROOM: 69
};
export function hostFailureOf(exitCode: number | null): HostFailureReason | undefined {
  return (Object.keys(HOST_EXIT_CODES) as HostFailureReason[]).find((reason) => HOST_EXIT_CODES[reason] === exitCode);
}
/** How long a host that stops may take before it is ended. */
export const HOST_STOP_BUDGET_MS = 60_000;

export type HostToMainMessage =
  | { type: 'ready' }
  | { type: 'failed'; reason: HostFailureReason; message: string }
  /** Whether the computer has to stay awake now. Main lets go by itself when the host ends. */
  | { type: 'keep-awake'; on: boolean }
  | ({ type: 'native-call'; id: number } & NativeCall)
  | { type: 'connection-key'; id: number; connectionId: string; request: ConnectionKeyRequest }
  | ({ type: 'git-host-lend'; id: number } & GitHostLendRequest)
  /**
   * The host refused a token main lent (401): main asks it whose the token is, and the link expires
   * when it no longer says.
   */
  | { type: 'git-host-refused'; provider: import('../remoteWork').RemoteProvider };

/** Why the app shows no page of a server. At `WORK` and `AWAY` it goes on trying; at the others the person's own step comes first. */
export type ServerFailure = 'SIGN_IN' | 'KEY_UNKNOWN' | 'KEY_CHANGED' | 'SSH' | 'SYSTEM' | 'DOWNLOAD' | 'DISK_FULL' | 'INSTALL' | 'LOGOUT' | 'WORK' | 'APP_OLDER' | 'AWAY' | 'HOST';

/** The systems of a server that its program exists for. */
export const SERVER_SYSTEMS = ['linux-x64', 'linux-arm64'] as const;
export type ServerSystem = (typeof SERVER_SYSTEMS)[number];

/** What the window shows of the host that it is connected to, while that is not simply ready. */
export type HostStatus =
  /** `server`: it is a server's, by the name that the person's `ssh` knows. */
  | { state: 'stopped'; reason: 'SERVER'; server: string; failure: ServerFailure; details: string }
  /** `installing`: a server's program is on its way there, in percent. */
  | { state: 'starting'; server?: string; installing?: number }
  | { state: 'ready' }
  | { state: 'restarting'; server?: string; details: string }
  | { state: 'stopped'; reason: HostFailureReason | 'CRASHED'; message: string; details: string };
