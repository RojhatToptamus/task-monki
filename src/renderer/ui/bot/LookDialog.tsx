import { useState } from 'react';
import type { CharacterId } from '../../../shared/bot';
import { Button } from '../../parts/Button';
import { CharacterChoice } from '../../parts/Character';
import { Dialog } from '../../parts/Dialog';
import { Field } from '../../parts/Field';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';

/** What a bot is called and how it looks. */
export function LookDialog({ name: before, character, taken, onSave, onClose }: {
  name: string;
  character: CharacterId;
  /** The names of the other bots. */
  taken: readonly string[];
  onSave(look: { name: string; character: CharacterId }): Promise<unknown> | void;
  onClose(): void;
}) {
  const [name, setName] = useState(before);
  const [look, setLook] = useState(character);
  const step = useAction();
  const words = name.trim();
  const known = taken.some((other) => other.toLocaleLowerCase() === words.toLocaleLowerCase());
  const busy = Boolean(step.running);
  return (
    <Dialog title="Name and look" step={step} onClose={onClose} onSubmit={() => { if (words && !known) void step.run(async () => { await onSave({ name: words, character: look }); }); }}
      action={<Button look="main" submits state={step.state()} busy="Saving…" disabled={!words || known}>Save</Button>}>
      <Field label="Name" error={known ? 'Another bot has this name' : undefined}><TextField value={name} onChange={setName} starts maxLength={24} disabled={busy} autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} /></Field>
      <Field label="Look" group={false}><CharacterChoice value={look} onChange={setLook} disabled={busy} /></Field>
    </Dialog>
  );
}
