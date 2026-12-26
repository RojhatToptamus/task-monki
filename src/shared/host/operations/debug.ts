import { object, query } from './spec';
import type { RemoteArtifactInput, RemoteProtocolMessageInput } from './remoteInputs';
import type { ProtocolMessageRecord, ReadArtifactRequest, ReadProtocolMessageRequest } from '../../contracts';

/** Stored artifacts and raw protocol messages, for the debug surfaces. */
export const DEBUG_OPERATIONS = {
  /** Through a hub only the task's diff and walkthrough records and a review's own output, within a page's budget. */
  readArtifact: query<ReadArtifactRequest, string, RemoteArtifactInput>({
    parse: object('the request'),
    fromStores: true,
    remote: { access: 'readCode' }
  }),
  /**
   * Through a hub a message one of the task's records names, as a member who reads the repository
   * reads the task: redacted, without the runner's addresses or folders outside the worktree.
   */
  readProtocolMessage: query<ReadProtocolMessageRequest, ProtocolMessageRecord, RemoteProtocolMessageInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
} as const;
