import { ChevronDown } from 'lucide-react';
import type { AgentRuntimeDescriptor } from '../../shared/agent';
import { ActionMenu } from './ActionMenu';
import { ProviderMark } from './ProviderMark';

/**
 * Who answers the next message, as a composer chip led by the agent's mark like every model chip:
 * the conversation's agent (`CHAT`), or no agent (`NONE`), last. The agent's model is chosen in
 * the conversation's settings.
 */
export function DiscourseModeMenu({ value, agent, disabled, onChange }: {
  value: 'CHAT' | 'NONE';
  /** The answering agent's runtime, which names it; absent where the host chooses it (a runner). */
  agent?: Pick<AgentRuntimeDescriptor, 'displayName' | 'billing'>;
  disabled: boolean;
  onChange(policy: 'CHAT' | 'NONE'): void;
}) {
  const name = agent?.displayName ?? 'Agent';
  const summary = value === 'NONE' ? 'No agent' : name;
  return (
    <ActionMenu
      className="tm-composer-chip"
      selection="single"
      side="top"
      align="start"
      disabled={disabled}
      label={`Answered by: ${summary}`}
      trigger={<>
        {value === 'NONE' ? null : <ProviderMark agent={agent} size={13} />}
        <span>{summary}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </>}
      items={[
        { id: 'CHAT', label: name, pressed: value === 'CHAT', onSelect: () => onChange('CHAT') },
        { id: 'NONE', label: 'No agent', pressed: value === 'NONE', onSelect: () => onChange('NONE') }
      ]}
    />
  );
}
