import type {
  AgentExecutionSettings,
  RunRecord,
  Task
} from '../../shared/contracts';
import { normalizeAgentApprovalsReviewer } from '../../shared/contracts';

/**
 * The settings of a turn after `run`: the run's, the task's over them, and the turn's own request.
 * A task's settings name what its first turn starts on, so a later turn keeps the model and effort
 * the run ran on (a first turn may choose others).
 */
export function followUpSettings(
  task: Task,
  run: RunRecord,
  overrides: AgentExecutionSettings | undefined,
  readOnly: boolean
): AgentExecutionSettings {
  // Only on the runtime the run ran on: another runtime's model means nothing to the next turn's.
  const { model, modelProvider, reasoningEffort } = run.requestedSettings;
  const sameRuntime = (overrides?.runtimeId ?? task.runtimeId) === run.runtimeId;
  const ranOn: AgentExecutionSettings = model && sameRuntime ? { model, modelProvider, reasoningEffort } : {};
  return mergeRunSettings({
    readOnly,
    settings: [withoutConnection(run.requestedSettings), task.agentSettings, ranOn, overrides]
  });
}

/**
 * A turn's settings without the connection it ran on: the next turn resolves its own, the
 * one its task or request names, else its provider's active source, so a switched source applies.
 */
export function withoutConnection(settings: AgentExecutionSettings): AgentExecutionSettings {
  const { connectionId: _connection, ...rest } = settings;
  return rest;
}

export function portableSecuritySettings(
  settings: AgentExecutionSettings
): AgentExecutionSettings {
  return {
    sandbox: settings.sandbox,
    networkAccess: settings.networkAccess,
    approvalPolicy: settings.approvalPolicy,
    approvalsReviewer: settings.approvalsReviewer
  };
}

export function mergeRunSettings(input: {
  readOnly: boolean;
  settings: Array<AgentExecutionSettings | undefined>;
}): AgentExecutionSettings {
  const defaultSandbox: NonNullable<AgentExecutionSettings['sandbox']> = input.readOnly
    ? 'READ_ONLY'
    : 'WORKSPACE_WRITE';
  const requestedSettings: AgentExecutionSettings = Object.assign(
    {
      sandbox: defaultSandbox,
      networkAccess: false,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    } satisfies AgentExecutionSettings,
    ...input.settings.filter(Boolean)
  );
  const approvalPolicy = input.readOnly
    ? 'never'
    : (requestedSettings.approvalPolicy ?? 'on-request');
  return {
    ...requestedSettings,
    sandbox: input.readOnly
      ? 'READ_ONLY'
      : (requestedSettings.sandbox ?? defaultSandbox),
    networkAccess: input.readOnly
      ? false
      : (requestedSettings.networkAccess ?? false),
    approvalPolicy,
    approvalsReviewer:
      input.readOnly || approvalPolicy === 'never'
        ? 'user'
        : normalizeAgentApprovalsReviewer(requestedSettings.approvalsReviewer)
  };
}

export function assertContinuable(run: RunRecord): void {
  if (
    !['COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(
      run.status
    )
  ) {
    throw new Error(`Run ${run.id} cannot continue while it is ${run.status}.`);
  }
}

export function assertRetryable(
  run: RunRecord,
  implementationRetryRequired = false
): void {
  if (
    !['FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(run.status) &&
    !(run.status === 'COMPLETED' && implementationRetryRequired)
  ) {
    throw new Error(`Run ${run.id} cannot be retried while it is ${run.status}.`);
  }
}

export function assertForkable(run: RunRecord): void {
  if (
    !['COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(
      run.status
    )
  ) {
    throw new Error(`Run ${run.id} cannot be forked while it is ${run.status}.`);
  }
}
