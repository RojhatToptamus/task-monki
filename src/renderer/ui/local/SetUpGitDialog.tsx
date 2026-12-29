import { useState } from 'react';
import type { FolderPlan, LeftOutWhy, SetUpGitRequest } from '../../../shared/folderPlan';
import { pluralize } from '../../model/formatting';
import { abbreviateHomePath } from '../../model/repositories';
import { Button } from '../../parts/Button';
import { Checkboxes } from '../../parts/Checkbox';
import { Dialog } from '../../parts/Dialog';
import { Disclosure } from '../../parts/Disclosure';
import { Fact, Facts } from '../../parts/Facts';
import { Field } from '../../parts/Field';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { useAction } from '../../parts/useAction';

const WHY: Record<LeftOutWhy, string> = { SECRET: 'Holds a secret', MADE_AGAIN: 'Made again', LARGE: 'Over 50 MB', REPOSITORY: 'A repository of its own' };

/**
 * Gives a folder its first commit. The person sees before what goes in and what stays out, and nothing is made until they press. What
 * holds a secret is only told: no choice puts it in.
 */
export function SetUpGitDialog({ plan, onSetUp, onClose }: { plan: FolderPlan; onSetUp(request: SetUpGitRequest): Promise<unknown>; onClose(): void }) {
  const { kind, folder, files, top, leftOut, doubtful } = plan;
  const [goes, setGoes] = useState<string[]>(() => top.map(({ name }) => name));
  const [putIn, setPutIn] = useState<string[]>([]);
  const step = useAction();
  const busy = Boolean(step.running);
  const count = top.filter(({ name }) => goes.includes(name)).reduce((sum, entry) => sum + entry.files, 0) + putIn.length;
  const secrets = leftOut.some(({ why }) => why === 'SECRET');
  return (
    <Dialog title={kind === 'NO_GIT' ? 'This folder isn’t in Git yet' : 'This repository has no commits yet'} detail={<Text role="code">{abbreviateHomePath(folder)}</Text>} step={step} onClose={onClose}
      action={<Button look="main" state={step.state()} busy="Setting up Git…" onPress={() => void step.run(() => onSetUp({ path: folder, leaveOut: top.filter(({ name }) => !goes.includes(name)).map(({ name }) => name), putIn }))}>Set up Git</Button>}>
      {files ? (
        <Field group label={`${pluralize(count, 'file')} in the first commit`}>
          <Checkboxes finds="Find a file or folder" disabled={busy} chosen={goes} onChange={setGoes} options={top.map(({ name, folder: isFolder }) => ({ value: name, label: isFolder ? `${name}/` : name }))} />
        </Field>
      ) : <Text>{leftOut.length || doubtful.length ? 'No file is left for the first commit, so it is empty.' : 'The folder is empty, and so is its first commit.'}</Text>}
      {doubtful.length ? (
        <Field group label="Look at these first" help="They stay out unless you check them.">
          <Checkboxes disabled={busy} chosen={putIn} onChange={setPutIn} options={doubtful.map((file) => ({ value: file, label: file, note: 'May hold a password' }))} />
        </Field>
      ) : null}
      {leftOut.length ? (
        <Stack gap="lines">
          <Disclosure open={secrets && leftOut.length <= 6} label={`${leftOut.length} left out`}>
            <Facts wraps>{leftOut.map(({ path, why }) => <Fact key={path} label={WHY[why]}><Text role="code">{path}</Text></Fact>)}</Facts>
          </Disclosure>
          <Text role="note">They stay on this computer, and .gitignore keeps them out from now on.</Text>
        </Stack>
      ) : null}
    </Dialog>
  );
}
