import { Icon } from './Icon';
import type { AgentExecutionPolicyPreset } from '../../shared/contracts';
import { ActionMenu } from './ActionMenu';

/**
 * What the agent may touch, as one chip in a composer toolbar: the runtime's
 * access presets, then network access where the preset leaves it to the person.
 */
export function AccessMenu({ presets, selected, networkOn, disabled = false, onPresetChange, onNetworkChange }: {
  presets: readonly AgentExecutionPolicyPreset[];
  /** The preset the settings match; none when they were saved outside the presets. */
  selected?: AgentExecutionPolicyPreset;
  networkOn: boolean;
  disabled?: boolean;
  onPresetChange(preset: AgentExecutionPolicyPreset): void;
  onNetworkChange(on: boolean): void;
}) {
  const networkFixed = selected?.networkAccess === 'DISABLED' || selected?.networkAccess === 'REQUIRED';
  const summary = `${selected?.label ?? 'Own access'}${networkOn ? ', network on' : ''}`;
  return (
    <ActionMenu
      className="tm-composer-chip"
      label={`Access: ${summary}`}
      side="top"
      align="start"
      disabled={disabled || presets.length === 0}
      trigger={<>
        <span>{summary}</span>
        <Icon name="chevron-down" size={13} />
      </>}
      items={[
        ...presets.map((preset) => ({
          id: preset.id,
          label: preset.label,
          pressed: preset.id === selected?.id,
          onSelect: () => onPresetChange(preset)
        })),
        ...(networkFixed ? [] : [{
          id: 'network',
          label: 'Network access',
          pressed: networkOn,
          separated: true,
          onSelect: () => onNetworkChange(!networkOn)
        }])
      ]}
    />
  );
}
