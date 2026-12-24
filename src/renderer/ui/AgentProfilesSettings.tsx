import { useId, useState, type FormEvent } from 'react';
import {
  AGENT_PROFILE_LIMITS,
  type CustomAgentProfile,
  type SaveAgentProfileRequest
} from '../../shared/agentProfiles';
import { AGENT_PROFILE_STARTERS } from '../model/agentProfileStarters';
import { SettingsPane, SettingsRow } from './SettingsPane';
import { ActionButton, useAction } from './useAction';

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
  // Saving or deleting the profile open, one at a time; why the last failed stays in the editor.
  const action = useAction<'save' | 'delete'>();
  const busy = Boolean(action.running);
  const error = action.error?.message;
  const [deleting, setDeleting] = useState(false);
  const instructionHelpId = useId();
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
  return (
    <SettingsPane id="profiles" title="Profiles" action={!draft ? (
      <button
        type="button"
        className="primary-button button--sm"
        disabled={profiles.length >= AGENT_PROFILE_LIMITS.maxProfiles}
        title={
          profiles.length >= AGENT_PROFILE_LIMITS.maxProfiles
            ? 'Delete a profile before creating another.'
            : undefined
        }
        onClick={() => edit({ name: '', description: '', instructions: '' })}
      >
        New profile
      </button>
    ) : undefined}>
      {draft ? (
        <form className="tm-profile-editor" onSubmit={(event) => void save(event)}>
          {!draft.id ? (
            <label className="field">
              <span>Start from</span>
              <select
                defaultValue=""
                disabled={busy}
                onChange={(event) => {
                  const starter = AGENT_PROFILE_STARTERS.find(
                    (candidate) => candidate.name === event.target.value
                  );
                  edit(starter ? { ...starter } : { name: '', description: '', instructions: '' });
                }}
              >
                <option value="">Blank profile</option>
                {AGENT_PROFILE_STARTERS.map((starter) => (
                  <option key={starter.name}>{starter.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="field">
            <span>Name</span>
            <input
              required
              value={draft.name}
              maxLength={AGENT_PROFILE_LIMITS.nameCharacters}
              disabled={busy}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="field">
            <span>When to use</span>
            <input
              value={draft.description}
              maxLength={AGENT_PROFILE_LIMITS.descriptionCharacters}
              disabled={busy}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </label>
          <label className="field">
            <span>Instructions</span>
            <textarea
              required
              aria-describedby={instructionHelpId}
              rows={10}
              value={draft.instructions}
              disabled={busy}
              onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
            />
          </label>
          <small id={instructionHelpId}>
            Describe working methods, checks, and useful outputs. Up to 16 KB.
          </small>
          {error ? (
            <p role="alert" className="form-warning">
              {error}
            </p>
          ) : null}
          {deleting ? (
            <div
              className="tm-profile-editor__delete"
              role="group"
              aria-label="Confirm profile deletion"
            >
              <p>
                Delete {draft.name} from the library? Existing tasks and Designs keep their
                saved instructions.
              </p>
              <button
                type="button"
                className="outline-button"
                disabled={busy}
                onClick={() => setDeleting(false)}
              >
                Keep profile
              </button>
              <ActionButton action={action} step="delete" className="danger-button" label="Delete profile" disabled={busy}
                onRun={async () => {
                  await onDeleteAgentProfile(draft.id!);
                  edit(undefined);
                }} />
            </div>
          ) : null}
          <div className="tm-profile-editor__actions">
            {draft.id && !deleting ? (
              <button
                type="button"
                className="danger-button"
                disabled={busy}
                onClick={() => setDeleting(true)}
              >
                Delete profile
              </button>
            ) : null}
            <button
              type="button"
              className="outline-button"
              disabled={busy}
              onClick={() => edit(undefined)}
            >
              Cancel
            </button>
            <ActionButton action={action} step="save" type="submit" className="primary-button" label="Save profile" busyLabel="Saving…"
              disabled={busy || !draft.name.trim() || !draft.instructions.trim()} />
          </div>
        </form>
      ) : profiles.length ? (
        <div className="tm-settings__list">
          {profiles.map((profile) => (
            <SettingsRow key={profile.id} label={profile.name} {...(profile.description ? { description: profile.description } : {})}>
              <div className="tm-settings__steps">
                <button
                  type="button"
                  className="outline-button"
                  onClick={() => edit({ ...profile })}
                  aria-label={`Edit ${profile.name}`}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="outline-button"
                  disabled={profiles.length >= AGENT_PROFILE_LIMITS.maxProfiles}
                  onClick={() =>
                    edit({
                      name: `${profile.name.slice(0, AGENT_PROFILE_LIMITS.nameCharacters - 5)} copy`,
                      description: profile.description,
                      instructions: profile.instructions
                    })
                  }
                  aria-label={`Duplicate ${profile.name}`}
                >
                  Duplicate
                </button>
              </div>
            </SettingsRow>
          ))}
        </div>
      ) : (
        <p className="tm-settings__empty">No profiles</p>
      )}
    </SettingsPane>
  );
}
