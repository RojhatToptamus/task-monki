import type { NativeCall } from '../shared/host/desktopHost';
import { isSafeExternalUrl } from './rendererTrust';

/** The parts of Electron's `shell` the host may use. */
export interface NativeShell {
  /** Electron's answer: an error message, or '' when the file opened. */
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
  openExternal(url: string): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * A preview on loopback, including a service's own `<name>.localhost` address, or an https page
 * without credentials in its address.
 */
export function isOpenableExternalUrl(candidate: string): boolean {
  if (isSafeExternalUrl(candidate)) return true;
  try {
    const url = new URL(candidate);
    const loopback = LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith('.localhost');
    return url.protocol === 'http:' && loopback && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * The native bridge: what the host asks main to do with the operating system's shell.
 * Anything else is refused.
 */
export class NativeServices {
  constructor(private readonly shell: NativeShell) {}

  async call(call: NativeCall): Promise<unknown> {
    switch (call.method) {
      case 'openPath': {
        const error = await this.shell.openPath(call.args[0]);
        if (error) throw new Error(error);
        return undefined;
      }
      case 'revealPath':
        this.shell.showItemInFolder(call.args[0]);
        return undefined;
      case 'openExternal':
        if (!isOpenableExternalUrl(call.args[0])) throw new Error('Task Monki opens only loopback previews and https pages.');
        await this.shell.openExternal(call.args[0]);
        return undefined;
      default:
        throw new Error(`Main does not serve ${(call as { method: unknown }).method}.`);
    }
  }
}
