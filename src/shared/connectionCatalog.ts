import type { AgentUsageWindow } from './usageLimits';
import type { AgentModel } from './agent';
import type { ConnectionState } from './connections';

/**
 * A model as the picker names it: by its connection and its runtime's model id, so one model
 * under two connections is two entries.
 */
export interface ConnectionModel extends AgentModel {
  connectionId: string;
}

/** One connection's models, kept from its last start and read again when Settings › Agents asks. */
export interface ConnectionCatalog {
  connectionId: string;
  runtimeId: string;
  models: ConnectionModel[];
  /** How much of its limits the account has used, as its agent said last; absent where it says nothing. */
  usage?: AgentUsageWindow[];
  /** When the models were last read; absent until the connection's process first started. */
  refreshedAt?: string;
  /** Why the last read failed, in the runtime's words. */
  error?: string;
  /** The connection's own state; a system connection's is its runtime's own login's. */
  state: ConnectionState;
  /**
   * Whether a turn can start on this connection now, from its own state and process, never another
   * login's: a connected ChatGPT plan starts while the person's own Codex is signed out. A system
   * connection's follows its runtime's readiness.
   */
  startable: boolean;
  /** Why not, with what the person can do, such as "Sign in to ChatGPT again, then retry." */
  unavailableReason?: string;
}
