import { useRef, useState } from 'react';
import { Button } from '../../parts/Button';
import { Dialog } from '../../parts/Dialog';
import { Field } from '../../parts/Field';
import { Text } from '../../parts/Text';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';
import { useGitHostLinks } from '../gitHostLinks';
import { gitHubUse } from '../useGitHubYes';

export interface FolderQuestion {
  title: string;
  step: string;
  busy: string;
  /** Takes the folder; a failure stays in the dialog. */
  take(folder: string): Promise<void>;
  /** Gets a repository from GitHub into a new folder at `place`, where one can be named in place of a folder. */
  get?(repository: string, options: { signal: AbortSignal; onPercent(percent: number): void }): Promise<void>;
  place?: string;
}

/** `owner/name`, also as the address of its page. A path begins with `~` or `/`. */
const REPOSITORY = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/u;

/** Asks for a folder on a server by its path, since the folder picker of this computer cannot show it, or for a repository on GitHub. */
export function FolderDialog({ question, onClose }: { question: FolderQuestion; onClose(): void }) {
  const { get, place } = question;
  const [given, setGiven] = useState('');
  const [percent, setPercent] = useState(0);
  const running = useRef<AbortController>(undefined);
  const take = useAction();
  const links = useGitHostLinks();
  const path = given.trim();
  const repository = get && REPOSITORY.exec(path)?.[1];
  const connected = links?.statuses.GITHUB?.state === 'connected';
  const submit = () => {
    if (!path) return;
    void take.run(async () => {
      if (!repository) await question.take(path);
      else {
        const { signal } = running.current = new AbortController();
        setPercent(0);
        await get(repository, { signal, onPercent: setPercent }).catch((error: unknown) => { if (!signal.aborted) throw error; });
      }
      onClose();
    });
  };
  const close = () => {
    if (take.running) running.current?.abort();
    else onClose();
  };
  return (
    <Dialog title={question.title} width="question" step={take} cancels={Boolean(repository)} onClose={close} onSubmit={submit}
      action={repository && !connected
        ? <Button look="main" onPress={() => { onClose(); links?.openSettings(); }}>Connect GitHub</Button>
        : <Button look="main" state={take.state()} busy={repository ? `Getting it… ${percent}%` : question.busy} submits disabled={!path}>{question.step}</Button>}>
      <Field label={get ? 'Folder or GitHub repository' : 'Path of its folder'}>
        <TextField value={given} placeholder={get ? '~/code/shop or owner/shop' : '~/code/shop'} disabled={Boolean(take.running)} autoComplete="off" onChange={(next) => { setGiven(next); take.clear(); }} />
      </Field>
      {repository ? <Text role="note">{`It goes to ${place}/${repository.split('/')[1]}. ${gitHubUse('The server', links?.statuses.GITHUB?.account?.login)}`}</Text> : null}
    </Dialog>
  );
}
