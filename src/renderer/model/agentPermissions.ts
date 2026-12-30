import {
  normalizeAgentApprovalsReviewer,
  type AgentCommandApprovalDecision,
  type AgentCommandApprovalRequest,
  type AgentApprovalsReviewer,
  type AgentExecutionPolicyPreset,
  type AgentExecutionSettings,
  type AgentModel,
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

/** What a person can choose from, with the chosen one also where it is not offered. */
export function offeredPresets(
  presets: readonly AgentExecutionPolicyPreset[],
  selected: AgentExecutionPolicyPreset | undefined
): readonly AgentExecutionPolicyPreset[] {
  return presets.filter((preset) => preset.offered !== false || preset === selected);
}

/** Whether an agent with this access goes no further than its folder, or what it reads, without a word of the person. Settings that match no preset do not say so. */
export function asksPerson(preset: AgentExecutionPolicyPreset | undefined): boolean {
  if (!preset) return false;
  return preset.repositoryMutation === 'DENY' || (preset.approvalsReviewer === 'user' && preset.approvalPolicy.toLocaleLowerCase() !== 'never' && (preset.repositoryMutation === 'ASK' || preset.sandbox !== 'DANGER_FULL_ACCESS'));
}

/** Why the model does not take this access, in one sentence; none where it does, or where nothing is known. `beside`: the access is named right there. */
export function presetRefusal(
  preset: Pick<AgentExecutionPolicyPreset, 'id' | 'label'> | undefined,
  model: Pick<AgentModel, 'displayName' | 'model' | 'unavailablePresetIds'> | undefined,
  { beside = false } = {}
): string | undefined {
  return preset && model?.unavailablePresetIds?.includes(preset.id)
    ? `${model.displayName || model.model} does not offer ${beside ? 'this' : preset.label}.`
    : undefined;
}

/** The settings of a preset. An agent that works without the internet asks when it needs it. */
export function settingsForExecutionPolicyPreset(preset: AgentExecutionPolicyPreset): AgentPermissionSettings {
  return {
    sandbox: preset.sandbox,
    networkAccess: preset.networkAccess === 'REQUIRED',
    approvalPolicy: preset.approvalPolicy,
    approvalsReviewer: preset.approvalsReviewer
  };
}

export function isAgentNetworkAccessEnabled(
  settings: AgentExecutionSettings
): boolean {
  return settings.sandbox === 'DANGER_FULL_ACCESS' || settings.networkAccess === true;
}
