import { useEffect, useState } from 'react';
import type { LocalWorktreeSetup, Repository } from '../../shared/contracts';
import { WORKTREE_SETUP_LIMITS, worktreeSetupProblem } from '../../shared/worktreeSetup';
import { failureMessage } from '../model/failureMessage';
import { Button } from '../parts/Button';
import { Dialog } from '../parts/Dialog';
import { Field } from '../parts/Field';
import { IconButton } from '../parts/IconButton';
import { List } from '../parts/List';
import { Picker, PickerControl } from '../parts/picker';
import { Row } from '../parts/Row';
import { TextField } from '../parts/TextField';
import { useAction } from '../parts/useAction';
import { useHost } from './hostContext';

/** What prepares each new worktree of a repository: the files that come along, by name, and one command. */
export function WorktreeSetupDialog({ repository, onClose }: { repository: Repository; onClose(): void }) {
  const { ops } = useHost();
  const [setup, setSetup] = useState<LocalWorktreeSetup>(repository.worktreeSetup ?? { files: [], command: '' });
  const [adding, setAdding] = useState(false);
  /** The files of the folder that Git ignores, read as the dialog opens, or why they could not be. */
  const [offered, setOffered] = useState<string[] | string>();
  const saving = useAction();
  const busy = Boolean(saving.running);
  useEffect(() => {
    let current = true;
    void ops.listSetupFiles(repository.id).then((files) => { if (current) setOffered(files); }, (error: unknown) => { if (current) setOffered(failureMessage(error, 'The folder could not be read.')); });
    return () => { current = false; };
  }, [ops, repository.id]);
  const change = (next: Partial<LocalWorktreeSetup>) => {
    setSetup({ ...setup, ...next });
    saving.clear();
  };
  const left = Array.isArray(offered) ? offered.filter((file) => !setup.files.includes(file)) : [];
  return (
    <Dialog title={`Setup for ${repository.name}`} step={saving} close="Cancel" onClose={onClose}
      onSubmit={() => void saving.run(async () => {
        const problem = worktreeSetupProblem(setup);
        if (problem) throw new Error(problem);
        await ops.saveWorktreeSetup({ repositoryId: repository.id, ...setup });
        onClose();
      })}
      action={<Button look="main" state={saving.state()} busy="Saving…" submits>Save</Button>}>
      <Field group label="Files to copy" help="From your folder into each new worktree. Only their names are kept."
        end={<Picker label="Files that Git ignores" open={adding} onOpenChange={setAdding} width="wide" align="end" search={{ placeholder: 'Find' }}
          busy={offered === undefined} empty={typeof offered === 'string' ? offered : left.length ? undefined : setup.files.length ? 'No other file that Git ignores' : 'Git ignores no file here'}
          groups={left.length ? [{ key: 'files', choices: left.map((file) => ({ value: file, label: file })) }] : []}
          onChoose={(file) => change({ files: [...setup.files, file] })}
          trigger={<PickerControl look="chip" label="Add file" value="Add file" aria-expanded={adding} disabled={busy || setup.files.length >= WORKTREE_SETUP_LIMITS.files} />} />}>
        {setup.files.length ? (
          <List label="Files to copy">
            {setup.files.map((file) => (
              <Row key={file} code name={file} steps={<IconButton icon="close" label={`Remove ${file}`} disabled={busy} onPress={() => change({ files: setup.files.filter((other) => other !== file) })} />} />
            ))}
          </List>
        ) : null}
      </Field>
      <Field label="Command" help="Runs in each new worktree before the first message.">
        <TextField code value={setup.command} disabled={busy} placeholder="npm ci" autoComplete="off" maxLength={WORKTREE_SETUP_LIMITS.commandLength} onChange={(command) => change({ command })} />
      </Field>
    </Dialog>
  );
}
