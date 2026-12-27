import type { TaskManagerAppSettings } from './agent';
import type { ClipboardAttachmentImage } from './attachments';
import type { GitHostLinkStatus } from './gitHost';
import type { HostStatus } from './host/desktopHost';
import type { RemoteProvider } from './remoteWork';

type Appearance = Pick<TaskManagerAppSettings, 'theme' | 'themePreset'>;

/**
 * This computer's Git host links: main holds them and lends their tokens per operation to the host.
 * The page starts and ends them here and never sees a token, except the one the person pastes, which
 * goes straight to main.
 */
export interface GitHostLinksBridge {
  /** The link as it stands; GitHub's looks for GitHub CLI's sign-in again. */
  status(provider: RemoteProvider): Promise<GitHostLinkStatus>;
  /** Links with a pasted access token, which main checks once and keeps. */
  connect(provider: RemoteProvider, token: string): Promise<GitHostLinkStatus>;
  disconnect(provider: RemoteProvider): Promise<GitHostLinkStatus>;
  onStatus(listener: (provider: RemoteProvider, status: GitHostLinkStatus) => void): () => void;
}

/**
 * The desktop's bridge to main: This computer's host port and status, and the native actions
 * that need the person's own machine. Every host operation travels on the port.
 */
export interface TaskMonkiDesktopBridge {
  /** The server whose host this page shows, instead of this computer's. */
  server?: {
    /** As the person's `ssh` knows it. */
    name: string;
    /** This computer's appearance, which every page has. */
    appearance: { read(): Promise<Appearance>; write(change: Partial<Appearance>): Promise<Appearance> };
    /** GitHub for this server, which main reaches in its place while a call of the page is under way (`GitHubSteps`). */
    gitHub: {
      /** Opens the step of the call that the page makes next: its operation, and its task or the repository that it gets. */
      begin(op: string, subject: string): Promise<number>;
      /** Ends it. `done`: the call worked. `wanted`: a repository that the server asked for without the person's yes. */
      end(step: number, done: boolean): Promise<{ wanted?: string }>;
      /** The person's yes to a repository on this server. */
      allow(repository: string): Promise<void>;
    };
  };
  /** The servers that the person added. A change of the computer loads the page anew, so these stay as long as it stands. */
  servers: {
    names: readonly string[];
    /** Keeps a server, by the name that the person's `ssh` knows, and shows it. */
    add(name: string): Promise<void>;
    /** Shows a server, or this computer without a name. */
    show(name?: string): Promise<void>;
    /** Takes a server off the list. Its host goes on. */
    forget(name: string): Promise<void>;
    /** Deletes the host with its data from the server that shows, and takes it off the list. */
    delete(name: string): Promise<void>;
    /** The servers that can use a repository on GitHub. */
    withGitHub(): Promise<readonly string[]>;
    /** Takes that back for all repositories of a server. */
    disallowGitHub(name: string): Promise<void>;
  };
  /**
   * Asks main for a port to This computer's host. Once the host is ready, the port arrives as a window
   * message carrying `request`, so the page takes only the port it asked for.
   */
  connectHost(request: number): Promise<HostStatus>;
  onHostStatus(listener: (status: HostStatus) => void): () => void;
  /** The stopped state's steps: Restart, and Show data folder for data it could not read. */
  /** `setAsideOlderData`: Start fresh, where an older version saved this computer's data. */
  /** `stopWork`: an older host of a server is stopped for the update though it works. */
  restartHost(options?: { setAsideOlderData?: boolean; stopWork?: boolean }): Promise<void>;
  revealData(): Promise<void>;
  native: {
    chooseRepositoryFolder(): Promise<string | undefined>;
    readClipboardImage(): Promise<ClipboardAttachmentImage | undefined>;
  };
  /**
   * Connections' keys: pasted into main's own keychain through this bridge, never a host
   * operation. Main keeps a key as `safeStorage` ciphertext and tells This computer's host, which
   * checks it once and says so with `connection.updated`. Present where main keeps keys: a
   * capability the page offers Add key by.
   */
  connectionKeys?: {
    /** Whether this system keeps keys in an OS keychain; where it does not (Linux's `basic_text`), Add key is refused. */
    available(): Promise<boolean>;
    /** Keeps a key for a key connection, replacing any it had; resolves with its last four characters. */
    save(input: { connectionId: string; key: string }): Promise<{ lastFour: string }>;
  };
  /** Present where main holds the links: a capability the page offers the hosts' rows by. */
  gitHosts?: GitHostLinksBridge;
}
