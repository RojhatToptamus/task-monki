import {
  normalizeAgentApprovalsReviewer,
  type AgentCommandApprovalDecision,
  type AgentCommandApprovalRequest,
  type AgentApprovalsReviewer,
  type AgentExecutionPolicyPreset,
  type AgentExecutionSettings,
  type AgentProviderPermissionAction,
  type InteractionRequestRecord
} from '../../shared/contracts';

export interface AgentProviderCommandOption {
  id: string;
  label: string;
  action: AgentProviderPermissionAction;
  providerRemembersChoice: boolean;
  decision: AgentCommandApprovalDecision;
}

export function availableProviderCommandOptions(
  interaction: InteractionRequestRecord,
  request: AgentCommandApprovalRequest
): AgentProviderCommandOption[] {
  return (request.providerOptions ?? []).flatMap((option) =>
    interaction.allowedActions.includes(option.action)
      ? [{
          ...option,
          decision: {
            interactionType: 'COMMAND_APPROVAL',
            action: option.action,
            providerOptionId: option.id
          }
        }]
      : []
  );
}

/** The files that one tool call asks to change, with the lines that go and come; none where the request does not say them. */
export function requestedEdits(request: Pick<AgentCommandApprovalRequest, 'commandActions'>): Array<{ path: string; diff: string }> {
  return (request.commandActions ?? []).flatMap((action) => {
    if (!isRecord(action) || action.kind !== 'edit' || !Array.isArray(action.content)) return [];
    return action.content.flatMap((part) => (isRecord(part) && part.type === 'diff' && typeof part.path === 'string' && typeof part.newText === 'string'
      ? [{ path: part.path, diff: changedLines(typeof part.oldText === 'string' ? part.oldText : '', part.newText) }] : []));
  });
}

/** What differs between two texts: their lines without the equal ones before and after, but for two on each side. */
function changedLines(before: string, after: string): string {
  const old = before ? before.replace(/\n$/u, '').split('\n') : [];
  const next = after ? after.replace(/\n$/u, '').split('\n') : [];
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  let end = 0;
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end += 1;
  const around = 2;
  return [
    ...old.slice(Math.max(0, start - around), start).map((line) => `  ${line}`),
    ...old.slice(start, old.length - end).map((line) => `- ${line}`),
    ...next.slice(start, next.length - end).map((line) => `+ ${line}`),
    ...old.slice(old.length - end, old.length - end + around).map((line) => `  ${line}`)
  ].join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface AgentPermissionSettings {
  sandbox: NonNullable<AgentExecutionSettings['sandbox']>;
  networkAccess: boolean;
  approvalPolicy: string;
  approvalsReviewer: AgentApprovalsReviewer;
}

export function matchingExecutionPolicyPreset(
  presets: readonly AgentExecutionPolicyPreset[],
  settings: AgentExecutionSettings
): AgentExecutionPolicyPreset | undefined {
  const sandbox = settings.sandbox ?? 'WORKSPACE_WRITE';
  const approvalPolicy = settings.approvalPolicy ?? 'on-request';
  const approvalsReviewer = normalizeAgentApprovalsReviewer(settings.approvalsReviewer);
  return presets.find((preset) =>
    preset.sandbox === sandbox &&
    preset.approvalPolicy === approvalPolicy &&
    preset.approvalsReviewer === approvalsReviewer &&
    (preset.networkAccess !== 'DISABLED' || !isAgentNetworkAccessEnabled(settings)) &&
    (preset.networkAccess !== 'REQUIRED' || isAgentNetworkAccessEnabled(settings))
  );
}

/** Network access under a preset: a required preset turns it on, a disabled one off, and an optional one follows the request. */
export function presetNetworkAccess(
  preset: Pick<AgentExecutionPolicyPreset, 'networkAccess'> | undefined,
  requested: boolean | undefined
): boolean {
  if (preset?.networkAccess === 'REQUIRED') return true;
  if (preset?.networkAccess === 'DISABLED') return false;
  return requested === true;
}

export function settingsForExecutionPolicyPreset(
  preset: AgentExecutionPolicyPreset,
  options: { networkAccess?: boolean } = {}
): AgentPermissionSettings {
  return {
    sandbox: preset.sandbox,
    networkAccess: presetNetworkAccess(preset, options.networkAccess),
    approvalPolicy: preset.approvalPolicy,
    approvalsReviewer: preset.approvalsReviewer
  };
}

export function isAgentNetworkAccessEnabled(
  settings: AgentExecutionSettings
): boolean {
  return settings.sandbox === 'DANGER_FULL_ACCESS' || settings.networkAccess === true;
}
