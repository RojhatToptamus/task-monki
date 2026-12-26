import { useState } from 'react';
import {
  AGENT_PROFILE_LIMITS,
  type CustomAgentProfile,
  type SaveAgentProfileRequest
} from '../../shared/agentProfiles';
import { AGENT_PROFILE_STARTERS } from '../model/agentProfileStarters';
import { SettingsList } from './settingsList';
import { Card } from '../parts/Card';
import { Line } from '../parts/Line';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { TextField } from '../parts/TextField';
import { Field } from '../parts/Field';
import { Button } from '../parts/Button';
import { useAction } from '../parts/useAction';
import { Select } from '../parts/Select';
import { Notice } from '../parts/Notice';
import { Empty } from '../parts/Empty';

export interface AgentProfilesSettingsActions {
  onSaveAgentProfile(input: SaveAgentProfileRequest): Promise<void>;
  onDeleteAgentProfile(profileId: string): Promise<void>;
}

export function AgentProfilesSettings({
  profiles,
  onSaveAgentProfile,
  onDeleteAgentProfile
}: AgentProfilesSettingsActions & {
  profiles: readonly CustomAgentProfile[];
}) {
  const [draft, setDraft] = useState<SaveAgentProfileRequest>();
  const [startedFrom, setStartedFrom] = useState('');
  // Saving or deleting the profile open, one at a time; why the last failed stays in the editor.
  const action = useAction<'save' | 'delete'>();
  const busy = Boolean(action.running);
  const error = action.error?.message;
  const [deleting, setDeleting] = useState(false);
  const edit = (next: SaveAgentProfileRequest | undefined) => {
    setDraft(next);
    action.clear();
    setDeleting(false);
  };
  const save = () => {
    if (!draft) return;
    void action.run(async () => {
      await onSaveAgentProfile(draft);
      edit(undefined);
    }, 'save');
  };
  const full = profiles.length >= AGENT_PROFILE_LIMITS.maxProfiles ? 'Delete a profile before creating another.' : undefined;
  return (
    <Section title="Profiles" steps={!draft ? (
      <Button look="main" held={full} onPress={() => edit({ name: '', description: '', instructions: '' })}>New profile</Button>
    ) : undefined}>
      {draft ? (
        <Stack onSubmit={save}>
          {!draft.id ? (
            <Field label="Start from">
              <Select
                label="Start from"
                fills
                value={startedFrom}
                disabled={busy}
                options={[{ value: '', label: 'Blank profile' }, ...AGENT_PROFILE_STARTERS.map((starter) => ({ value: starter.name, label: starter.name }))]}
                onChange={(name) => {
                  setStartedFrom(name);
                  const starter = AGENT_PROFILE_STARTERS.find((candidate) => candidate.name === name);
                  edit(starter ? { ...starter } : { name: '', description: '', instructions: '' });
                }}
              />
            </Field>
          ) : null}
          <Field label="Name">
            <TextField required value={draft.name} maxLength={AGENT_PROFILE_LIMITS.nameCharacters} disabled={busy} onChange={(name) => setDraft({ ...draft, name })} />
          </Field>
          <Field label="When to use">
            <TextField value={draft.description} maxLength={AGENT_PROFILE_LIMITS.descriptionCharacters} disabled={busy} onChange={(description) => setDraft({ ...draft, description })} />
          </Field>
          <Field label="Instructions" help="Up to 16 KB.">
            <TextField required lines={10} value={draft.instructions} disabled={busy} onChange={(instructions) => setDraft({ ...draft, instructions })} />
          </Field>
          <Notice>{error}</Notice>
          {deleting ? (
            <Card title={`Delete ${draft.name}?`} note="Tasks and Designs that use it keep their copy." steps={[
              <Button key="delete" look="danger" state={action.state('delete')} disabled={busy} onPress={() => void action.run(async () => {
                await onDeleteAgentProfile(draft.id!);
                edit(undefined);
              }, 'delete')}>Delete profile</Button>,
              <Button key="keep" disabled={busy} onPress={() => setDeleting(false)}>Keep profile</Button>
            ]} />
          ) : null}
          <Line end={<>
            <Button disabled={busy} onPress={() => edit(undefined)}>Cancel</Button>
            <Button look="main" state={action.state('save')} busy="Saving…" submits disabled={busy || !draft.name.trim() || !draft.instructions.trim()}>Save profile</Button>
          </>}>
            {draft.id && !deleting ? <Button look="danger" disabled={busy} onPress={() => setDeleting(true)}>Delete profile</Button> : null}
          </Line>
        </Stack>
      ) : profiles.length ? (
        <SettingsList>
          {profiles.map((profile) => (
            <Row key={profile.id} name={profile.name} note={profile.description} steps={<>
              <Button label={`Edit ${profile.name}`} onPress={() => edit({ ...profile })}>Edit</Button>
              <Button label={`Duplicate ${profile.name}`} held={full} onPress={() =>
                  edit({
                    name: `${profile.name.slice(0, AGENT_PROFILE_LIMITS.nameCharacters - 5)} copy`,
                    description: profile.description,
                    instructions: profile.instructions
                  })
                }>Duplicate</Button>
            </>} />
          ))}
        </SettingsList>
      ) : (
        <Empty>No profiles</Empty>
      )}
    </Section>
  );
}
