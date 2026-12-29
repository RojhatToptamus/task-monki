import { useState } from 'react';
import type { Repository } from '../../shared/contracts';
import { pathWords } from '../../shared/pathWords';
import { Button } from '../parts/Button';
import { Dialog } from '../parts/Dialog';
import { Field } from '../parts/Field';
import { TextField } from '../parts/TextField';
import { useAction } from '../parts/useAction';

/** How a page makes a project on the computer that it shows. */
export interface ProjectMaker {
  /** The folder that a new project goes to unless the person says otherwise. */
  place(): Promise<string>;
  /** The computer's own choice of a folder; absent where the picker would show another computer. */
  choose?(): Promise<string | undefined>;
  /** Takes a folder that the person chooses, and gives it a history where it has none; absent where the page cannot ask. */
  add?(): Promise<void>;
  /** Makes it, and with `taskId` the chat's task in it; resolves once the app lists it. */
  create(path: string, taskId?: string): Promise<Repository>;
}

/**
 * A new project: its name and its folder, which is one line, so the person sees all that is made. The name is the
 * folder's last part, and either field changes both.
 */
export function NewProjectDialog({ maker, place, title = '', taskId, onMade, onClose }: {
  maker: ProjectMaker;
  /** `ProjectMaker.place`, read before it opened. */
  place: string;
  /** What the project is about, such as the name of its chat. */
  title?: string;
  /** The chat that goes there as a task. */
  taskId?: string;
  onMade(repository: Repository): void;
  onClose(): void;
}) {
  const between = place.includes('\\') ? '\\' : '/';
  const [folder, setFolder] = useState(() => `${place}${between}${pathWords(title)}`);
  const at = Math.max(folder.lastIndexOf('/'), folder.lastIndexOf('\\')) + 1;
  const name = folder.slice(at);
  const making = useAction();
  const busy = Boolean(making.running);
  const change = (next: string) => {
    setFolder(next);
    making.clear();
  };
  return (
    <Dialog title="New project" step={making} close="Cancel" onClose={onClose}
      onSubmit={() => { if (name.trim()) void making.run(async () => onMade(await maker.create(folder, taskId))); }}
      action={<Button look="main" state={making.state()} busy="Making the project…" submits disabled={!name.trim()}>{taskId ? 'Make it a task' : 'Create project'}</Button>}>
      <Field label="Name">
        <TextField value={name} disabled={busy} starts autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} onChange={(next) => change(folder.slice(0, at) + next.replace(/[/\\]/gu, ''))} />
      </Field>
      <Field label="Folder" end={maker.choose ? <Button disabled={busy} onPress={() => void maker.choose!().then((chosen) => { if (chosen) change(`${chosen}${between}${name}`); }, () => undefined)}>Choose</Button> : null}>
        <TextField code value={folder} disabled={busy} autoComplete="off" onChange={change} />
      </Field>
    </Dialog>
  );
}
