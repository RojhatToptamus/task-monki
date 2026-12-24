import type {
  AcpSessionConfigOption,
  AcpSessionModeState
} from './AcpProtocol';

/** Exact ACP session selections owned by the provider adapter. */
export interface AcpNativeSessionState {
  sessionId: string;
  modes: AcpSessionModeState | null;
  configOptions: AcpSessionConfigOption[];
}
