import type { AgentRuntimeId } from './agent';

/** What one turn changed, from the files before it and after it, as Task Monki reads them in Git. */
export interface TurnChanges {
  /** The files before the turn and, once counted, now or at its end: trees in the private store of snapshots. */
  before: string;
  after?: string;
  files: number;
  additions: number;
  deletions: number;
  at: string;
}

/** A turn that began with the chat's story, because its agent did not have it: how much of it it got. */
export interface TurnHandover {
  /** The agent that had the chat before, where another one goes on. */
  fromRuntimeId?: AgentRuntimeId;
  messages: number;
  messagesTotal: number;
  answers: number;
  answersTotal: number;
}
