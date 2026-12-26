import type { DiffFile } from '../model/diffEvidence';
import { Icon, type IconName } from '../parts/Icon';
import { reviewFileKind, type ReviewFileKind } from '../model/reviewOrder';

const KIND_ICONS: Record<ReviewFileKind, IconName> = {
  code: 'file-code',
  text: 'file-text',
  data: 'file-data',
  image: 'picture',
  script: 'terminal',
  lock: 'file-data',
  config: 'file-data'
};

/**
 * A changed file's mark, in every list and head that names the file: a new or
 * deleted file says so by its shape, in the diff's own green or red; any other
 * file shows what it is, in its row's ink.
 */
export function FileMark({ file }: { file: Pick<DiffFile, 'path' | 'status'> }) {
  if (file.status === 'added') return <Icon name="file-added" size={13} className="tm-file-mark tm-file-mark--added" label={fileStatusLabel(file)} />;
  if (file.status === 'deleted') return <Icon name="file-deleted" size={13} className="tm-file-mark tm-file-mark--deleted" label={fileStatusLabel(file)} />;
  return <Icon name={KIND_ICONS[reviewFileKind(file.path)]} size={13} className="tm-file-mark" />;
}

/** What a new or deleted file's mark says, for a control whose own name hides the mark's. */
export function fileStatusLabel(file: Pick<DiffFile, 'status'>): string | undefined {
  return file.status === 'added' ? 'New file' : file.status === 'deleted' ? 'Deleted file' : undefined;
}
