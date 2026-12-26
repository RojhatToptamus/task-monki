import type { AgentExecutionPolicyPreset } from '../../shared/contracts';
import { offeredPresets } from '../model/agentPermissions';
import { Menu } from '../parts/Menu';

/** What the agent may do, as one chip among the tools of a message field: the same few names for every agent, from the least to the most. */
export function AccessMenu({ presets, selected, disabled = false, onChange }: {
  presets: readonly AgentExecutionPolicyPreset[];
  /** The preset the settings match; none when they were saved outside the presets. */
  selected: AgentExecutionPolicyPreset | undefined;
  disabled?: boolean;
  onChange(preset: AgentExecutionPolicyPreset): void;
}) {
  const shown = selected?.label ?? 'Own access';
  return (
    <Menu look="chip" selection="single" align="start" label={`Access: ${shown}`} trigger={shown} disabled={disabled || presets.length === 0}
      items={offeredPresets(presets, selected).map((preset) => ({
        id: preset.id, label: preset.label, description: preset.description, pressed: preset === selected, onSelect: () => onChange(preset)
      }))} />
  );
}
