import { useEffect, useMemo, useState } from 'react';
import type { RunRecord } from '../../../shared/contracts';
import { parseGitDiffEvidenceForScope, type DiffFile } from '../../model/diffEvidence';
import { failureMessage } from '../../model/failureMessage';
import { Diff } from '../../parts/Diff';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { useChatContext, useHeld } from './chatContext';

/** What one turn changed, file by file, as Git has it: the first file open. */
export function TurnDiff({ run }: { run: RunRecord }) {
  const { host } = useChatContext();
  const [read, setRead] = useState<{ after?: string; files?: DiffFile[]; error?: string }>({});
  const after = run.changes?.after;
  useEffect(() => {
    let current = true;
    void host.readTurnDiff?.(run.id).then(
      (diff) => { if (current) setRead(diff === undefined ? { after, error: 'This diff is too large to show here.' } : { after, files: parseGitDiffEvidenceForScope(diff, 'all') }); },
      (caught: unknown) => { if (current) setRead({ after, error: failureMessage(caught, 'The changes could not be read.') }); }
    );
    return () => { current = false; };
  }, [host, run.id, after]);
  if (read.error) return <Text block tone="quiet">{read.error}</Text>;
  return <Stack gap="items">{read.files?.map((file, index) => <ChangedFile key={file.path} file={file} first={index === 0} />)}</Stack>;
}

function ChangedFile({ file, first }: { file: DiffFile; first: boolean }) {
  const [open, setOpen] = useState(first);
  const held = useHeld();
  const lines = useMemo(() => file.blocks.flatMap((block) => block.lines), [file]);
  return <Diff path={file.path} additions={file.additions} deletions={file.deletions} open={open} onOpen={(press) => held(press, () => setOpen(!open))} lines={lines} />;
}
