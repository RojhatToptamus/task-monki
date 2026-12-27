import { useRef, useState, type RefObject } from 'react';
import { COMMIT_MESSAGE_MAX_LENGTH, type CommitChoice, type PendingCommit, type PendingCommitFile } from '../../shared/pendingCommit';
import { commitLines, commitStep, type CommitBefore, type CommitLine } from '../model/pendingCommit';
import { Button } from '../parts/Button';
import { Checkbox } from '../parts/Checkbox';
import { Dialog } from '../parts/Dialog';
import { DiffStat } from '../parts/Diff';
import { Field } from '../parts/Field';
import { Group } from '../parts/Group';
import { Link } from '../parts/Link';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Text } from '../parts/Text';
import { TextField } from '../parts/TextField';
import { useAction } from '../parts/useAction';
import { middleTruncatePath } from './preview/previewPresentation';

/**
 * A commit on this computer, seen before it is made: its message and its files, what is new first. What the person
 * leaves out stays in the folder as it is. `before` is the step that goes on after it. If files changed meanwhile, the
 * host refuses, `pending` comes anew, and what the person wrote and left out stays.
 */
export function CommitDialog({ pending, before, onCommit, onCancel, fallbackReturnFocusRef }: {
  pending: PendingCommit;
  before: CommitBefore;
  onCommit(choice: CommitChoice): Promise<void>;
  onCancel(): void;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [message, setMessage] = useState(pending.message);
  // Only what the person decided is kept: a file that came since stands as the host proposes it.
  const [decided, setDecided] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const commit = useAction();
  const field = useRef<HTMLElement>(null);
  const busy = Boolean(commit.running);
  const goesIn = (file: PendingCommitFile) => decided.get(file.path) ?? !file.leftOut;
  const choose = (files: readonly PendingCommitFile[], chosen: boolean) => setDecided((known) => new Map([...known, ...files.map((file) => [file.path, chosen] as const)]));
  const leaveOut = pending.files.filter((file) => !goesIn(file)).map((file) => file.path);
  const chosen = pending.files.length - leaveOut.length;
  const step = commitStep(before, chosen, message);
  const submit = () => {
    if (!step.held) void commit.run(() => onCommit({ seen: pending.seen, message, leaveOut }));
  };
  const fileRow = (file: PendingCommitFile, under = '') => (
    <Row key={file.path} code inner={Boolean(under)} end={<><FileWord file={file} /><DiffStat additions={file.additions} deletions={file.deletions} /></>}
      name={<Checkbox checked={goesIn(file)} disabled={busy} onChange={(checked) => choose([file], checked)} label={<FileName path={file.path} from={file.previousPath} under={under} />} />} />
  );
  const rows = (line: CommitLine) => {
    if ('file' in line) return [fileRow(line.file)];
    const { folder, files } = line;
    const inside = files.filter(goesIn).length;
    const shown = open.has(folder);
    const count = inside && inside < files.length ? `${inside} of ${files.length} files` : `${files.length} files`;
    return [
      <Row key={folder} code end={<Text role="note" tone="quiet">New</Text>}
        steps={<Link opens={shown} onPress={() => setOpen((known) => new Set(shown ? [...known].filter((name) => name !== folder) : [...known, folder]))}>{count}</Link>}
        name={<Checkbox checked={inside === files.length} disabled={busy} onChange={(all) => choose(files, all)} label={<FileName path={folder} />} />} />,
      ...(shown ? files.map((file) => fileRow(file, folder)) : [])
    ];
  };
  return (
    <Dialog title="Commit" top step={commit} onClose={onCancel} onSubmit={submit} initialFocusRef={field} fallbackReturnFocusRef={fallbackReturnFocusRef}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey) || event.nativeEvent.isComposing) return;
        event.preventDefault();
        submit();
      }}
      // Said at the foot, where no line of the list moves for it.
      aside={pending.reviewed && chosen > 0 && pending.files.some((file) => goesIn(file) === Boolean(file.leftOut))
        ? <Text role="note" tone="waiting" live>The review will not count for this commit</Text> : null}
      action={<Button look="main" state={commit.state()} busy="Committing…" submits held={step.held}>{step.label}</Button>}>
      <Field label="Message">
        <TextField ref={field} lines={2} value={message} maxLength={COMMIT_MESSAGE_MAX_LENGTH} disabled={busy} onChange={setMessage}
          onFocus={(event) => { if (!event.target.selectionEnd) event.target.setSelectionRange(message.length, message.length); }} />
      </Field>
      <Group><List label="Files">{commitLines(pending.files).flatMap(rows)}</List></Group>
    </Dialog>
  );
}

/** What happened to a file, in one quiet word. A changed file says it by its counts. */
function FileWord({ file }: { file: PendingCommitFile }) {
  const word = file.status === 'added' ? 'New' : file.status === 'deleted' ? 'Deleted' : file.status === 'renamed' ? 'Moved' : undefined;
  return word ? <Text role="note" tone="quiet">{word}</Text> : null;
}

/** A file's name with its folder, as every list of files writes it, from the folder that it stands `under`. Its whole path is its tooltip. */
function FileName({ path, from, under = '' }: { path: string; from?: string | undefined; under?: string }) {
  const at = path.lastIndexOf('/', path.length - 2);
  const folder = path.slice(under.length, Math.max(at, under.length));
  return (
    <Text role="code" lines={1} title={from ? `${from} → ${path}` : path}>
      {path.slice(at + 1)}{folder ? <> <Text role="note" tone="quiet">{middleTruncatePath(folder, 36)}</Text></> : null}
    </Text>
  );
}
