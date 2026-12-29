import {
  AGENT_NAMES,
  CODEX_RUNTIME_ID,
  type AgentCapability,
  type AgentRuntimeCapabilities,
  type AgentRuntimeDescriptor
} from '../../../shared/agent';
import { BOT_EXTENSION } from '../../../shared/agentExecutionSupport';
import { BROWSER_DEV_ISOLATION_CAPABILITY } from '../BrowserDevAgentBoundary';

const stable = (detail?: string): AgentCapability => ({ maturity: 'stable', detail });
const unsupported = (detail?: string): AgentCapability => ({
  maturity: 'unsupported',
  detail
});

export function codexCapabilities(input: {
  designSkillAccess?: { available: boolean; detail?: string };
  designBrowserVerification?: { available: boolean; detail?: string };
  /** Why it cannot speak for a bot. */
  noBots?: string;
} = {}): AgentRuntimeCapabilities {
  const designSkillAccess = input.designSkillAccess ?? { available: true };
  const designBrowserVerification = input.designBrowserVerification ?? {
    available: true
  };
  return {
    runtimeId: CODEX_RUNTIME_ID,
    executionPolicy: {
      defaultPresetId: 'approve-for-me',
      detail:
        'Codex enforces managed filesystem/process boundaries and supports native or Task Monki-reviewed approvals.',
      presets: [
        {
          id: 'isolated-read-only',
          label: 'Read only',
          description: 'Reads and answers. Changes no files.',
          sandbox: 'READ_ONLY',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          repositoryMutation: 'DENY',
          networkAccess: 'DISABLED'
        },
        {
          id: 'restricted',
          label: 'No questions',
          description: 'Works in its folder, without the internet, and asks nothing.',
          offered: false,
          sandbox: 'WORKSPACE_WRITE',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          repositoryMutation: 'ALLOW',
          networkAccess: 'DISABLED'
        },
        {
          id: 'ask-for-approval',
          label: 'Ask me',
          description: 'Works in its folder. Asks before it goes further.',
          sandbox: 'WORKSPACE_WRITE',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          repositoryMutation: 'ALLOW',
          networkAccess: 'OPTIONAL'
        },
        {
          id: 'approve-for-me',
          label: 'Approve for me',
          description: 'A second agent checks what it asks for.',
          sandbox: 'WORKSPACE_WRITE',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'auto_review',
          repositoryMutation: 'ALLOW',
          networkAccess: 'OPTIONAL'
        },
        {
          id: 'full-access',
          label: 'Full access',
          description: 'Never asks. Reaches all files and the internet.',
          sandbox: 'DANGER_FULL_ACCESS',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          repositoryMutation: 'ALLOW',
          networkAccess: 'REQUIRED'
        }
      ]
    },
    readOnlyTurns: stable(
      'Uses the shared read-only turn path with an attested Codex permission profile.'
    ),
    modelCatalog: stable('Discovered through model/list.'),
    activeTurnSteering: stable('Adds input to the currently active regular turn.'),
    turnInterruption: stable('Interrupts the active turn while preserving its thread.'),
    attachmentDelivery: stable('Every file goes by its path, which the attested permission profile opens for reading, and a picture also as a picture.'),
    extensions: {
      [BROWSER_DEV_ISOLATION_CAPABILITY]: stable(
        'Codex attests the active permission profile, exact workspace roots, and disabled network/tool boundary.'
      ),
      [BOT_EXTENSION]: input.noBots ? unsupported(input.noBots) : stable('Runs in a home of its own, with the rules and tools of the app alone.'),
      'task-monki.design-instructions': stable(
        'Maps the shared Design instruction profile to Codex developer instructions.'
      ),
      'task-monki.design-skill-access': designSkillAccess.available
        ? stable('Adds a validated app-owned skill root to verified Design session read access.')
        : unsupported(
            designSkillAccess.detail ?? 'The app-owned Design skill pack is unavailable.'
          ),
      'task-monki.design-browser-verification': designBrowserVerification.available
        ? stable(
            'Uses one app-owned, same-turn browser tool with bounded text and image output.'
          )
        : unsupported(
            designBrowserVerification.detail ??
              'The Design browser is unavailable.'
          )
    }
  };
}

export const CODEX_RUNTIME_DESCRIPTOR: AgentRuntimeDescriptor = {
  id: CODEX_RUNTIME_ID,
  displayName: AGENT_NAMES[CODEX_RUNTIME_ID],
  kind: 'APP_SERVER',
  transport: 'STDIO',
  lifecycleScope: 'APPLICATION',
  startupPolicy: 'EAGER',
  billing: { provider: 'OpenAI', plan: 'ChatGPT' },
  ways: [
    { kind: 'chatgpt-plan', way: 'PLAN', signIn: ['BROWSER', 'DEVICE_CODE'] },
    { kind: 'openai-key', way: 'KEY' },
    { kind: 'system', way: 'OWN_LOGIN' }
  ],
  // Each runs a process outside the browser development server's loopback boundary.
  options: [
    {
      id: 'webSearch', label: 'Internet access', type: 'choice', default: 'disabled', browserDev: false,
      description: 'Live also lets a Design’s commands use the internet and other programs on this computer.',
      choices: [{ value: 'disabled', label: 'Off' }, { value: 'cached', label: 'Cached search' }, { value: 'live', label: 'Live' }]
    },
    { id: 'mcpServers', label: 'MCP servers', type: 'switch', default: 'off', browserDev: false },
    { id: 'apps', label: 'Apps and connectors', type: 'switch', default: 'off', browserDev: false }
  ]
};
