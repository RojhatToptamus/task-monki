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
