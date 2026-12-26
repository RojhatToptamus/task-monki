import { DiffStat } from '../parts/Diff';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Text } from '../parts/Text';

/** Changed files, the same wherever they are listed: what happened to each, its path with the name in the stronger ink, and its counts where they are known. */
export function ChangedFiles({ files }: { files: readonly { path: string; status: string; additions?: number | undefined; deletions?: number | undefined }[] }) {
  return (
    <List label="Changed files">
      {files.map((file) => {
        const name = file.path.lastIndexOf('/') + 1;
        // Git writes a file that it does not know yet as two question marks.
        const status = file.status === '??' ? 'added' : file.status;
        return <Row key={file.path} code lead={<Text role="note" title={status}>{status[0]!.toUpperCase()}</Text>}
          name={<Text title={file.path}><Text tone="quiet">{file.path.slice(0, name)}</Text>{file.path.slice(name)}</Text>}
          {...(file.additions === undefined ? {} : { end: <DiffStat additions={file.additions} deletions={file.deletions ?? 0} /> })} />;
      })}
    </List>
  );
}
