import { memo } from 'react';
import type { DiffFile } from '../model/diffEvidence';
import { DiffStat } from '../parts/Diff';
import { Icon } from '../parts/Icon';
import { Row } from '../parts/Row';
import { Text } from '../parts/Text';
import { FileMark } from './FileMark';

/**
 * A changed file in a list: its mark, its name with its folder, how much is said about it, and then its counts or that it was
 * viewed.
 */
export const ReviewFileRow = memo(function ReviewFileRow({ file, current, viewed, feedback, blocking, onSelect }: {
  file: DiffFile;
  current: boolean;
  viewed: boolean;
  /** Open findings, open discussions and the person's comments on the file. */
  feedback: number;
  /** An open finding in it blocks the change. */
  blocking: boolean;
  onSelect(fileId: string): void;
}) {
  const at = file.path.lastIndexOf('/');
  const name = file.path.slice(at + 1);
  return (
    <Row code lead={<FileMark file={file} />} name={<>{viewed ? <Text role="code" tone="quiet">{name}</Text> : name}{at > 0 ? <> <Text role="note" tone="quiet">{file.path.slice(0, at)}</Text></> : null}</>}
      and={{ 'data-file': name }} current={current} onPress={() => onSelect(file.id)} end={<>
        {feedback ? <Text role="note" tone={blocking ? 'failed' : 'quiet'}><Icon name="comment" size={13} label="Notes" /> {feedback}</Text> : null}
        {viewed ? <Icon name="check" size={13} label="Viewed" /> : <DiffStat additions={file.additions} deletions={file.deletions} />}
      </>} />
  );
});
