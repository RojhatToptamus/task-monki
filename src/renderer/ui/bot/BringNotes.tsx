import { useState } from 'react';
import type { BotImport } from '../../../shared/host/operations/bots';
import { pluralize } from '../../model/formatting';
import { Button } from '../../parts/Button';
import { Checkbox } from '../../parts/Checkbox';
import { Dialog } from '../../parts/Dialog';
import { Section } from '../../parts/Section';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { useAction } from '../../parts/useAction';

/** The agents that notes were found of: "Claude and Codex". */
export const importedFrom = (found: BotImport | undefined) => [...new Set(found?.notes.map(({ from }) => from) ?? [])].join(' and ');

/** What an agent knew before, note by note. */
export function BringNotes({ found, projects, chosen, onChoose, onClose }: {
  found: BotImport;
  projects: ReadonlyArray<{ id: string; name: string }>;
  chosen: readonly string[];
  onChoose(notes: readonly string[]): Promise<unknown> | void;
  onClose(): void;
}) {
  const [now, setNow] = useState(chosen);
  const step = useAction();
  const groups = [{ title: 'About you', notes: found.notes.filter(({ scope }) => scope === 'PERSON') }, ...projects.map(({ id, name }) => ({ title: name, notes: found.notes.filter(({ repositoryId }) => repositoryId === id) }))];
  const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' });
  return (
    <Dialog title={`Bring your notes from ${importedFrom(found)}`} width="form" step={step} onClose={onClose}
      action={<Button look="main" state={step.state()} busy="Adding…" onPress={() => void step.run(async () => { await onChoose(now); })}>{now.length ? `Add ${pluralize(now.length, 'note')}` : 'Add none'}</Button>}>
      <Stack gap="blocks">
        {groups.filter(({ notes }) => notes.length).map(({ title, notes }) => (
          <Section key={title} title={title}><Stack gap="items">{notes.map((note) => (
            <Checkbox key={note.id} label={note.text} note={day.format(new Date(note.at))} checked={now.includes(note.id)} onChange={(on) => setNow(on ? [...now, note.id] : now.filter((id) => id !== note.id))} />
          ))}</Stack></Section>
        ))}
        {found.skipped ? <Text role="note">{`${pluralize(found.skipped, 'note')} ${found.skipped === 1 ? 'was' : 'were'} skipped because ${found.skipped === 1 ? 'it gives' : 'they give'} a permission.`}</Text> : null}
      </Stack>
    </Dialog>
  );
}
