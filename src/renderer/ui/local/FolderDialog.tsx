import { useState } from 'react';
import { Button } from '../../parts/Button';
import { Dialog } from '../../parts/Dialog';
import { Field } from '../../parts/Field';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';

export interface FolderQuestion {
  title: string;
  step: string;
  busy: string;
  /** Takes the folder; a failure stays in the dialog. */
  take(folder: string): Promise<void>;
}

/** Asks for a folder on a server by its path: the folder picker of this computer cannot show it. */
export function FolderDialog({ question, onClose }: { question: FolderQuestion; onClose(): void }) {
  const [folder, setFolder] = useState('');
  const take = useAction();
  const path = folder.trim();
  return (
    <Dialog title={question.title} width="question" step={take} onClose={onClose}
      onSubmit={() => { if (path) void take.run(async () => { await question.take(path); onClose(); }); }}
      action={<Button look="main" state={take.state()} busy={question.busy} submits disabled={!path}>{question.step}</Button>}>
      <Field label="Path of its folder"><TextField value={folder} placeholder="~/code/shop" disabled={Boolean(take.running)} autoComplete="off" onChange={setFolder} /></Field>
    </Dialog>
  );
}
