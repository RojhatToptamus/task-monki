import { useState, type FormEvent } from 'react';
import {
  AGENT_PROFILE_LIMITS,
  type CustomAgentProfile,
  type SaveAgentProfileRequest
} from '../../shared/agentProfiles';
import { AGENT_PROFILE_STARTERS } from '../model/agentProfileStarters';
import { SettingsPane, SettingsRow } from './SettingsPane';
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
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    void action.run(async () => {
      await onSaveAgentProfile(draft);
      edit(undefined);
    }, 'save');
  };
  const full = profiles.length >= AGENT_PROFILE_LIMITS.maxProfiles ? 'Delete a profile before creating another.' : undefined;
  return (
    <SettingsPane id="profiles" title="Profiles" action={!draft ? (
      <Button look="main" held={full} onPress={() => edit({ name: '', description: '', instructions: '' })}>New profile</Button>
    ) : undefined}>
      {draft ? (
        <form className="tm-profile-editor" onSubmit={(event) => void save(event)}>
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
            <div
              className="tm-profile-editor__delete"
              role="group"
              aria-label="Confirm profile deletion"
            >
              <p>
                Delete {draft.name}? Tasks and Designs that use it keep their copy.
              </p>
              <Button disabled={busy} onPress={() => setDeleting(false)}>Keep profile</Button>
              <Button look="danger" state={action.state('delete')} disabled={busy} onPress={() => void action.run(async () => {
                  await onDeleteAgentProfile(draft.id!);
                  edit(undefined);
                }, 'delete')}>Delete profile</Button>
            </div>
          ) : null}
          <div className="tm-profile-editor__actions">
            {draft.id && !deleting ? (
              <Button look="danger" disabled={busy} onPress={() => setDeleting(true)}>Delete profile</Button>
            ) : null}
            <Button disabled={busy} onPress={() => edit(undefined)}>Cancel</Button>
            <Button look="main" state={action.state('save')} busy="Saving…" submits disabled={busy || !draft.name.trim() || !draft.instructions.trim()}>Save profile</Button>
          </div>
        </form>
      ) : profiles.length ? (
        <div className="tm-settings__list">
          {profiles.map((profile) => (
            <SettingsRow key={profile.id} label={profile.name} {...(profile.description ? { description: profile.description } : {})}>
              <div className="tm-settings__steps">
                <Button label={`Edit ${profile.name}`} onPress={() => edit({ ...profile })}>Edit</Button>
                <Button label={`Duplicate ${profile.name}`} held={full} onPress={() =>
                    edit({
                      name: `${profile.name.slice(0, AGENT_PROFILE_LIMITS.nameCharacters - 5)} copy`,
                      description: profile.description,
                      instructions: profile.instructions
                    })
                  }>Duplicate</Button>
              </div>
            </SettingsRow>
          ))}
        </div>
      ) : (
        <Empty>No profiles</Empty>
      )}
    </SettingsPane>
  );
}
