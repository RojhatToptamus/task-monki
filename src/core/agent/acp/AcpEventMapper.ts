import {
  type AgentCommandApprovalDecision,
  type AgentExecutionSettings,
  type AgentInteractionAction,
  type AgentItemStatus,
  type AgentItemType,
  type AgentJsonValue,
  type AgentProviderPermissionAction,
  type AgentPlanStep
} from '../../../shared/agent';
import {
  type AcpContentBlock,
  type AcpPermissionOption,
  type AcpSessionConfigOption,
  type AcpStopReason,
  type AcpToolCallStatus,
  type AcpToolKind
} from './AcpProtocol';
import { acpModelIdentity, type AcpRuntimeProfile } from './AcpRuntimeProfiles';
import type { AgentConnectionRefusalReason } from '../AgentConnectionRefusal';
import { AcpRpcError } from './AcpRpcClient';
import type { AcpNativeSessionState } from './AcpNativeSession';
import {
  redactAcpNativeValue,
  redactNativeString
} from './AcpNativeRedaction';

export function mapAcpToolStatus(status: AcpToolCallStatus | null | undefined): AgentItemStatus {
  switch (status) {
    case 'pending':
      return 'STARTED';
    case 'in_progress':
      return 'IN_PROGRESS';
    case 'completed':
      return 'COMPLETED';
    case 'failed':
      return 'FAILED';
    default:
      return 'UNKNOWN';
  }
}

export function mapAcpToolKind(kind: AcpToolKind | null | undefined): AgentItemType {
  switch (kind) {
    case 'edit':
    case 'delete':
    case 'move':
      return 'FILE_CHANGE';
    case 'execute':
      return 'COMMAND_EXECUTION';
    case 'fetch':
      return 'WEB_SEARCH';
    case 'search':
      return 'OTHER';
    case 'think':
      return 'REASONING_SUMMARY';
    default:
      return 'OTHER';
  }
}

export function mapAcpStopReason(
  stopReason: AcpStopReason
): 'completed' | 'failed' | 'interrupted' {
  switch (stopReason) {
    case 'end_turn':
      return 'completed';
    case 'cancelled':
      return 'interrupted';
    case 'refusal':
    case 'max_tokens':
    case 'max_turn_requests':
      return 'failed';
  }
}

/** ACP's JSON-RPC error for "authentication required" (`RequestError.authRequired`). */
export const ACP_AUTH_REQUIRED_CODE = -32000;
const ACP_NOT_FOUND_CODE = -32002;

/**
 * Whether the agent refused a turn, or the session it needs, for its connection's sign-in or key: ACP's
 * `authRequired` error ("Authentication required", -32000), which claude-agent-acp answers a prompt with when
 * Claude Code reports `authentication_failed`, its "run /login" message for an expired or revoked sign-in, or
 * a signed-out result, and Grok a new session. A usage limit, a rate limit, a billing hold, an overload or an
 * outage is an internal error with its category, never this one, and leaves the connection connected. A key
 * connection's refusal is its key's, any other its sign-in's.
 */
export function acpConnectionRefusal(cause: unknown, keyed: boolean): AgentConnectionRefusalReason | undefined {
  if (!(cause instanceof AcpRpcError) || cause.code !== ACP_AUTH_REQUIRED_CODE) return undefined;
  // Agents use -32000 for their own server errors too: only ACP's own words count.
  if (!/^Authentication required\b/u.test(cause.message)) return undefined;
  return keyed ? 'KEY' : 'SIGN_IN';
}

/**
 * Whether the agent says that it does not have a session any more, as each one said it when asked for one that is
 * not there: Claude and Antigravity with ACP's code for what is not found, OpenCode in words, Grok with its own
 * session folder missing, and Antigravity's resume with a session that it cannot read.
 */
export function acpSessionIsGone(cause: unknown): boolean {
  if (!(cause instanceof AcpRpcError)) return false;
  return cause.code === ACP_NOT_FOUND_CODE || /session not found|^Failed to read session\b/iu.test(cause.message) ||
    (isRecord(cause.data) && cause.data.code === 'FS_NOT_FOUND');
}

export function mapAcpPlanEntries(value: unknown): AgentPlanStep[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate): AgentPlanStep[] => {
    if (!isRecord(candidate) || typeof candidate.content !== 'string') return [];
    const status: AgentPlanStep['status'] =
      candidate.status === 'completed'
        ? 'COMPLETED'
        : candidate.status === 'in_progress'
          ? 'IN_PROGRESS'
          : 'PENDING';
    return [{ step: candidate.content, status }];
  });
}

export function textFromAcpContent(value: unknown): string | undefined {
  if (!isRecord(value) || value.type !== 'text' || typeof value.text !== 'string') {
    return undefined;
  }
  return value.text;
}

export function interactionActionsForAcpOptions(
  options: readonly AcpPermissionOption[]
): AgentInteractionAction[] {
  const actions: AgentInteractionAction[] = [];
  for (const option of options) {
    const action = agentActionForAcpPermissionKind(option.kind);
    if (!actions.includes(action)) actions.push(action);
  }
  actions.push('CANCEL');
  return actions;
}

export function permissionOutcomeForDecision(
  options: readonly AcpPermissionOption[],
  decision: AgentCommandApprovalDecision
): { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string } {
  if (decision.action === 'CANCEL') return { outcome: 'cancelled' };
  const providerOptionId =
    'providerOptionId' in decision ? decision.providerOptionId : undefined;
  if (!providerOptionId) {
    throw new Error('An ACP permission response requires the exact provider option ID.');
  }
  const selected = options.find((option) => option.optionId === providerOptionId);
  if (!selected) {
    throw new Error(`The ACP agent did not offer permission option ${providerOptionId}.`);
  }
  if (agentActionForAcpPermissionKind(selected.kind) !== decision.action) {
    throw new Error(
      `ACP permission option ${selected.optionId} does not represent ${decision.action}.`
    );
  }
  return { outcome: 'selected', optionId: selected.optionId };
}

export function agentActionForAcpPermissionKind(
  kind: AcpPermissionOption['kind']
): AgentProviderPermissionAction {
  switch (kind) {
    case 'allow_once':
    case 'allow_always':
      return 'ACCEPT';
    case 'reject_once':
    case 'reject_always':
      return 'DECLINE';
  }
}

export function acpPermissionKindForAgentAction(
  action: AgentProviderPermissionAction,
  providerRemembersChoice: boolean
): AcpPermissionOption['kind'] {
  switch (action) {
    case 'ACCEPT':
      return providerRemembersChoice ? 'allow_always' : 'allow_once';
    case 'DECLINE':
      return providerRemembersChoice ? 'reject_always' : 'reject_once';
  }
}

export function acpPermissionKindRemembersChoice(
  kind: AcpPermissionOption['kind']
): boolean {
  return kind === 'allow_always' || kind === 'reject_always';
}

export function observedSettingsFromAcpState(
  profile: AcpRuntimeProfile,
  state: AcpNativeSessionState,
  requested: AgentExecutionSettings
): AgentExecutionSettings {
  const modelSelector = state.configOptions.find(
    (option): option is Extract<AcpSessionConfigOption, { type: 'select' }> =>
      option.type === 'select' && option.category === 'model'
  );
  const observed = modelSelector && acpModelIdentity(profile, modelSelector.currentValue);
  const observedModel = observed?.model ?? requested.model ?? profile.defaultModel;
  const safeObservedModel = redactNativeString(observedModel);
  const thoughtLevel = acpThoughtLevelSelector(state);
  return {
    ...requested,
    runtimeId: profile.descriptor.id,
    model: safeObservedModel === observedModel ? observedModel : undefined,
    modelProvider: profile.defaultModelProvider === undefined && observed
      ? observed.modelProvider
      : requested.modelProvider ?? profile.defaultModelProvider,
    reasoningEffort: thoughtLevel?.currentValue,
    runtimeOptions: {
      ...requested.runtimeOptions,
      [profile.descriptor.id]: nativeSelectionOptionsValue(state)
    }
  };
}

export function acpThoughtLevelSelector(
  state: AcpNativeSessionState
): Extract<AcpSessionConfigOption, { type: 'select' }> | undefined {
  return state.configOptions.find(
    (option): option is Extract<AcpSessionConfigOption, { type: 'select' }> =>
      option.type === 'select' && option.category === 'thought_level'
  );
}

export function nativeSelectionOptionsValue(
  state: AcpNativeSessionState
): AgentJsonValue {
  const configValues = Object.fromEntries(
    state.configOptions
      .filter(
        (option) =>
          option.category !== 'model' &&
          option.category !== 'thought_level' &&
          !(state.modes && option.category === 'mode')
      )
      .map((option) => [option.id, option.currentValue])
  );
  return redactAcpNativeValue({
    ...(state.modes?.currentModeId ? { modeId: state.modes.currentModeId } : {}),
    ...(Object.keys(configValues).length > 0 ? { configValues } : {})
  });
}

export function requestedNativeConfigValues(
  runtimeId: string,
  settings: AgentExecutionSettings
): Record<string, string | boolean> {
  const value = settings.runtimeOptions?.[runtimeId];
  if (!isRecord(value)) return {};
  const configValues = isRecord(value.configValues) ? value.configValues : {};
  return Object.fromEntries(
    Object.entries(configValues).filter(
      (entry): entry is [string, string | boolean] =>
        typeof entry[1] === 'string' || typeof entry[1] === 'boolean'
    )
  );
}

export function promptInputModalities(capabilities: {
  image?: boolean;
  audio?: boolean;
} | undefined): string[] {
  return [
    'text',
    ...(capabilities?.image ? ['image'] : []),
    ...(capabilities?.audio ? ['audio'] : [])
  ];
}

export function acpTextBlock(text: string): AcpContentBlock {
  return { type: 'text', text };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
