import type { AgentRuntimeRunRecord } from '../../shared/agentRuntime';
import { comingTime } from '../../shared/comingTime';
import { readingFailure } from '../../shared/turnFailure';
import { UserFacingError } from '../../shared/userFacingError';

/** A run that only reads did not finish. Its message says why in a sentence without a full stop, and Details has the agent's own words. */
export class ReadingRunFailedError extends UserFacingError {
  override readonly name = 'ReadingRunFailedError';
  constructor(agent: string, run: Pick<AgentRuntimeRunRecord, 'status' | 'terminalReason' | 'recoveryState'>) {
    super(readingFailure(run as Parameters<typeof readingFailure>[0], agent, { time: comingTime })?.words ?? `${agent} could not finish`, { detail: run.terminalReason });
  }
}
