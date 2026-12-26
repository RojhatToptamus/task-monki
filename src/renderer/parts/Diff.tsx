import type { MouseEvent } from 'react';
import { diffLineCode, type DiffLine } from '../model/diffEvidence';

/** Shared line presentation for Evidence and configuration review. */
export function DiffLines({ lines, path, onOpenPathMenu }: {
  lines: DiffLine[];
  path?: string;
  onOpenPathMenu?(relativePath: string, event: MouseEvent, line?: number): void;
}) {
  return <div className="tm-difflines">
    {lines.filter(line => line.kind !== 'meta').map((line, index) => line.kind === 'hunk'
      ? <DiffHunkRow key={index} line={line} />
      : <DiffLineRow key={index} line={line} path={path} onOpenPathMenu={onOpenPathMenu} />)}
  </div>;
}

function DiffHunkRow({ line }: { line: DiffLine }) {
  return (
    <div className="tm-diffhunk">
      <code>{line.content}</code>
    </div>
  );
}

function DiffLineRow({
  line,
  path,
  onOpenPathMenu
}: {
  line: DiffLine;
  path?: string;
  onOpenPathMenu?(relativePath: string, event: MouseEvent, line?: number): void;
}) {
  const code = diffLineCode(line);
  const targetLine = line.newLine ?? line.oldLine;
  return (
    <div
      className={`tm-diffline tm-diffline--${line.kind}`}
      onContextMenu={(event) => path && onOpenPathMenu?.(path, event, targetLine)}
    >
      <span className="tm-diffline__num">{line.oldLine ?? ''}</span>
      <span className="tm-diffline__num">{line.newLine ?? ''}</span>
      <span className="tm-diffline__marker" aria-hidden="true">
        {line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '−' : ''}
      </span>
      <code>
        {line.kind === 'addition' || line.kind === 'deletion' ? (
          <span className="tm-diffline__change tm-visually-hidden">
            {line.kind === 'addition' ? 'Added: ' : 'Removed: '}
          </span>
        ) : null}
        {code || ' '}
      </code>
    </div>
  );
}

/** Lines added and removed, in the verified and blocked inks; a change with neither reads +0. */
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="tm-diffstat">
      {additions || !deletions ? <span className="tm-diffstat__added">+{additions}</span> : null}
      {deletions ? <span className="tm-diffstat__removed">−{deletions}</span> : null}
    </span>
  );
}
