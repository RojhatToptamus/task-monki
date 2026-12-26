import type { MouseEvent, ReactNode } from 'react';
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

/** The changed lines of one file under its name, the same in a chat and in a review. What is said about the lines stands under them as a band. Where its place has named the file it has a `label` in place of the `path`. */
export function Diff({ path = '', label = path, additions = 0, deletions = 0, steps, lines, children }: { path?: string; label?: string; additions?: number; deletions?: number; steps?: ReactNode; lines: DiffLine[]; children?: ReactNode }) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return (
    <section className="p-diff" aria-label={label}>
      {path ? <header className="p-diff__head p-quiet"><span className="p-diff__path" title={path}><span>{path.slice(0, -name.length)}</span>{name}</span><DiffStat additions={additions} deletions={deletions} />{steps}</header> : null}
      <DiffLines lines={lines} />
      {children ? <div className="p-diff__band">{children}</div> : null}
    </section>
  );
}
