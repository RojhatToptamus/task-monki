import type {
  AcpSessionConfigOption,
  AcpSessionModeState
} from './AcpProtocol';

/** Exact ACP session selections owned by the provider adapter. */
export interface AcpNativeSessionState {
  sessionId: string;
  modes: AcpSessionModeState | null;
  /** The config option that `modes` is read from, for an agent that names its modes by that option alone. */
  modeOptionId?: string;
  configOptions: AcpSessionConfigOption[];
}
