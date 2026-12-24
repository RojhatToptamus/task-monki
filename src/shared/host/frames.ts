import type { AppUpdateEvent } from '../contracts';
import type { HostErrorShape } from './errors';

/**
 * The frames a host and one client exchange on a duplex transport: a MessagePort on This
 * Mac. Each `call` gets one `result` with its id; calls run concurrently.
 */
export interface HostCallFrame {
  t: 'call';
  id: number;
  op: string;
  input?: unknown;
}

export type HostResultFrame =
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; error: HostErrorShape };

/** The host is serving this session; after a host restart, clients read again from here. */
export interface HostWelcomeFrame {
  t: 'welcome';
}

export interface HostEventFrame {
  t: 'event';
  event: AppUpdateEvent;
}

export type FromHostFrame = HostResultFrame | HostWelcomeFrame | HostEventFrame;
