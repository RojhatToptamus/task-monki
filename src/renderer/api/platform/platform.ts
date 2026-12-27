import type { ClipboardAttachmentImage } from '../../../shared/attachments';
import type { TaskManagerThemePreference, TaskManagerThemePreset } from '../../../shared/agent';
import type { Board, CreateBoardRequest, UpdateBoardRequest } from '../../../shared/contracts';
import type { DesignCanvasApi } from '../../../shared/designCanvas';
import type { GitHostLinksBridge, TaskMonkiDesktopBridge } from '../../../shared/desktopBridge';
import type { HostStatus } from '../../../shared/host/desktopHost';
import type { TaskManagerShellApi } from '../../../shared/shell';
import type { TeamHubPage, TeamHubStatus } from '../../../shared/teamHub';
import type { HostClient } from '../hostClient';
import type { HubClient } from '../hubClient';
import type { PersonPreferences } from '../../../shared/personPreferences';
import type { RunnerIdentities } from '../runnerConnections';

/**
 * What differs between the places the app runs: the desktop, the browser a hub serves, and
 * development. `main.tsx` builds one and renders `App` with it. It has no `kind`: the app offers
 * what a capability being present, a host's facts, the person's rights and a task's state allow.
 */
export interface Platform {
  /** This computer: its host and its engine. Absent in the browser. */
  local?: LocalPlatform;
  /** The person's account with their team's hub. */
  hub: HubAccount;
  /** The servers that the person added, and a change of the computer that shows. */
  servers?: Servers;
  /** What the person's own machine does for the page. */
  native: NativeAdapters;
  /** The desktop's window: its chrome and software updates. */
  window?: TaskManagerShellApi;
  /** The desktop's Design canvas: an isolated view for This computer's Designs and runners'. */
  designCanvas?: DesignCanvasApi;
  /** The browser's frame for a runner's Design, where there is no desktop canvas. */
  designFrames?: DesignFrames;
  /**
   * Saved views while the person is not signed in to a hub: This computer's, so they change only
   * while its engine is ready. A person signed in keeps theirs at the hub, on every client, so
   * the browser, which is always signed in, has none of its own.
   */
  views?: SavedViews;
  /** Appearance, kept where the saved views are. */
  preferences?: Preferences;
  /** The last appearance the person had, which the browser keeps so the next page's first frame shows it. */
  preferencesCache?: PreferencesCache;
  /**
   * The page's address, where the platform has one (the hub's browser app): it names the open task or the
   * view, so a reload keeps the place and a link opens it. The desktop has none.
   */
  location?: AppLocation;
  /**
   * The team settings a link to the app names (`/app/?settings=team:<id>`), opened as the app
   * starts: where the hub sends the person back from GitHub.
   */
  initialSettings?: 'team' | `team:${string}`;
  /**
   * The desktop's pins of runners' host keys, which stop a key being sealed to a runner whose
   * identity changed. The browser has none: the hub serves its page.
   */
  runnerIdentities?: RunnerIdentities;
}

/** A change of the computer loads the page anew. A step that is on its way gets its answer first. */
export interface Servers {
  names: readonly string[];
  /** The one that shows; absent for this computer. */
  shown?: string;
  /** Keeps a server, by the name that the person's `ssh` knows, and shows it. */
  add(name: string): Promise<void>;
  /** Shows a server, or this computer without a name. */
  show(name?: string): Promise<void>;
  /** Takes a server off the list. Its host goes on. */
  forget(name: string): Promise<void>;
  /** Deletes the host with its data from the server that shows, and forgets it. */
  delete(name: string): Promise<void>;
  /** The servers that can use a repository on GitHub. */
  withGitHub(): Promise<readonly string[]>;
  /** Takes that back for all repositories of a server, also from a step that runs. */
  disallowGitHub(name: string): Promise<void>;
}

/** Where the person is, as an address names it: the open task, else the view (the board when neither). */
export interface AppPlace {
  task?: string;
  view?: string;
}

export interface AppLocation {
  /** The place the address names now. */
  read(): AppPlace;
  /** The person went somewhere: a new history entry, so Back returns. */
  push(place: AppPlace): void;
  /** Back or Forward moved the address. */
  onChange(listener: (place: AppPlace) => void): () => void;
}

/**
 * The browser frames a runner's Design through the hub's preview origin. The hub's policy
 * for the page names the one Design's origin it was loaded for, so another Design loads the page.
 */
export interface DesignFrames {
  /** The runner's Design the page was loaded for (`/app/?design=<id>`), whose origin it may frame. */
  designId?: string;
  /** Loads the page for another runner's Design. */
  load(designId: string): void;
}

export interface LocalPlatform {
  /** This computer's host, which serves the person every operation. */
  host: HostClient;
  /** It makes Designs: it has what shows them. Without it the app names none. */
  designs?: true;
  /** Its engine as the window shows it; the development host has none to wait for. */
  engine?: LocalEngine;
  /** Where a key connection's key is given: the desktop's own bridge to main, never a host operation. */
  connectionKeys?: ConnectionKeys;
  /** This computer's Git host links, which main holds: present where main holds them. */
  gitHosts?: GitHostLinksBridge;
}

export type { GitHostLinksBridge } from '../../../shared/desktopBridge';

/**
 * The desktop's key entry for This computer's key connections: main keeps the key as
 * `safeStorage` ciphertext with its last four characters and tells the host, which checks it and
 * says so with `connection.updated`. The page never reads a key back.
 */
export type ConnectionKeys = NonNullable<TaskMonkiDesktopBridge['connectionKeys']>;

/** This computer's engine on the desktop: its status, and the stopped states' steps. */
export interface LocalEngine {
  status(): HostStatus;
  onStatus(listener: (status: HostStatus) => void): () => void;
  /** Starts it again, or connects to a server now. `stopWork`: its older host is stopped for the update though it works. */
  restart(options?: { stopWork?: boolean }): Promise<void>;
  /** Moves the data of an older version aside and starts without it. */
  startFresh(): Promise<void>;
  /** Shows this computer's data folder, for data Task Monki could not read. */
  revealData(): Promise<void>;
}

/** How a shared task's preview opens: in a browser window the page can point in, or in the system browser. */
export type TeamPreviewOpening = { kind: 'window' } | { kind: 'external'; open(url: string): Promise<void> };

/** Where the account stands, and the hub's client while it is signed in, one per hub. */
export interface HubAccountState {
  status: TeamHubStatus;
  client?: HubClient;
}

/**
 * The person's account with their team's hub: the browser's web session, which is the hub's own
 * page; none on the desktop and in development.
 */
export interface HubAccount {
  /** Where the account stands now; the same object until it changes, undefined until first known. */
  state(): HubAccountState | undefined;
  subscribe(listener: () => void): () => void;
  /** Starts signing in to a hub by its address, where the app signs in itself. */
  signIn?(hubUrl: string): Promise<unknown>;
  /** Opens the hub's page for the pending sign-in's code. */
  openSignInPage?(): Promise<void>;
  cancelSignIn?(): Promise<unknown>;
  signOut(): Promise<unknown> | void;
  /** The hub said the session ended: the account reads where it stands again, or signs in again. */
  onSignedOut(): void;
  /** One of the hub's own pages: linking GitHub, or Connect GitHub for a team. */
  openHubPage(page: TeamHubPage, organizationId?: string): Promise<void> | void;
  openPreview: TeamPreviewOpening;
}

/**
 * What the person's own machine does for the page, where the platform has it. Its folder picker
 * and clipboard reach This computer's tasks through its host's client (`HostClient.native`).
 */
export interface NativeAdapters {
  /** Opens a link outside the app: a new tab, or the system browser. */
  openExternal?(url: string): void;
  /** The image on the machine's clipboard, where the platform reads it beside the page's own paste: the desktop's. */
  readClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
}

/** The saved views over the app's lists. */
export interface SavedViews {
  /** What is held at once, so the first frame shows them: the last ones the platform cached. */
  known?(): Board[] | undefined;
  list(): Promise<Board[]>;
  create(input: CreateBoardRequest): Promise<Board>;
  update(input: UpdateBoardRequest): Promise<Board>;
  delete(boardId: string): Promise<void>;
  /** They changed elsewhere: on This computer's host, or on another client of the person's. */
  onChange(listener: () => void): () => void;
}

export interface Appearance {
  theme: TaskManagerThemePreference;
  themePreset: TaskManagerThemePreset;
}

/** The person's appearance. */
export interface Preferences {
  /** What is held at once, so the first frame shows it: the last one the platform cached. */
  known?(): Appearance | undefined;
  read(): Promise<Appearance>;
  write(change: Partial<Appearance>): Promise<Appearance>;
  /** It changed elsewhere, or can be read again: This computer's host or the hub came back, or another client wrote it. */
  onChange(listener: () => void): () => void;
}

/**
 * The last saved views and appearance as the hub or This computer's host answered them, kept between
 * pages for the first frame and for a hub that does not answer; the hub or the host holds their own.
 */
export interface PreferencesCache {
  read(): PersonPreferences | undefined;
  write(preferences: PersonPreferences): void;
  /** The person signed out: the page keeps nothing of theirs. */
  clear(): void;
}
