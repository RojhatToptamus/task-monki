import type { SoftwareUpdateState } from './softwareUpdate';

export type WindowChromePlatform = 'macos' | 'windows' | 'linux' | 'other';

/** What the window's own buttons stand on, and their ink, as `#rrggbb`. */
export interface WindowChromeColors { ground: string; ink: string }

export interface TaskManagerShellApi {
  windowChromePlatform: WindowChromePlatform;
  /** The page changed its zoom or its theme. */
  syncWindowChrome(colors: WindowChromeColors): void;
  getSoftwareUpdateState(): Promise<SoftwareUpdateState>;
  checkForSoftwareUpdates(): Promise<SoftwareUpdateState>;
  downloadSoftwareUpdate(): Promise<SoftwareUpdateState>;
  installSoftwareUpdate(): Promise<void>;
  onSoftwareUpdateState(listener: (state: SoftwareUpdateState) => void): () => void;
}
