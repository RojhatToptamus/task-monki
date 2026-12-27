import type { AgentExecutionPolicyPreset, AgentModel } from '../../shared/contracts';
import { offeredPresets, presetRefusal } from '../model/agentPermissions';
import { Menu } from '../parts/Menu';

/** What the agent may do, as one chip among the tools of a message field: the same few names for every agent, from the least to the most. */
export function AccessMenu({ presets, selected, model, disabled = false, onChange }: {
  presets: readonly AgentExecutionPolicyPreset[];
  /** The preset the settings match; none when they were saved outside the presets. */
  selected: AgentExecutionPolicyPreset | undefined;
  /** The model chosen beside it: what it does not offer cannot be chosen, and says so. */
  model?: AgentModel;
  disabled?: boolean;
  onChange(preset: AgentExecutionPolicyPreset): void;
}) {
  const shown = selected?.label ?? 'Own access';
  return (
    <Menu look="chip" selection="single" align="start" label={`Access: ${shown}`} trigger={shown} disabled={disabled || presets.length === 0}
      items={offeredPresets(presets, selected).map((preset) => {
        const refusal = preset === selected ? undefined : presetRefusal(preset, model, { beside: true });
        return {
          id: preset.id, label: preset.label, description: preset.description, pressed: preset === selected, onSelect: () => onChange(preset),
          ...(refusal ? { disabled: true, disabledReason: refusal } : {})
        };
      })} />
  );
}
