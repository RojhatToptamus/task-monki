import { useEffect, useId, useMemo, useState } from 'react';
import type { RunRecord } from '../../../shared/contracts';
import { diffLineCode, parseGitDiffEvidenceForScope, type DiffFile, type DiffLine } from '../../model/diffEvidence';
import type { TokenLine } from '../../model/syntaxHighlight';
import { failureMessage } from '../../model/failureMessage';
import { SyntaxCode } from '../../parts/Code';
import { useDiffSyntax } from '../../parts/useSyntaxLines';
import { OpenLine, useChatContext } from './chatContext';

/** What one turn changed, file by file, as Git has it: the first file open. */
export function TurnDiff({ run }: { run: RunRecord }) {
  const { host } = useChatContext();
  const [read, setRead] = useState<{ after?: string; files?: DiffFile[]; error?: string }>({});
  const after = run.changes?.after;
  useEffect(() => {
    let current = true;
    void host.readTurnDiff?.(run.id).then(
      (diff) => { if (current) setRead(diff === undefined ? { after, error: 'This diff is too large to show here.' } : { after, files: filesOf(diff) }); },
      (caught: unknown) => { if (current) setRead({ after, error: failureMessage(caught, 'The changes could not be read.') }); }
    );
    return () => { current = false; };
  }, [host, run.id, after]);
  if (read.error) return <p className="tm-chat-end__detail">{read.error}</p>;
  return <div className="tm-chat-files">{read.files?.map((file, index) => <ChangedFile key={file.path} file={file} first={index === 0} />)}</div>;
}

function filesOf(diff: string): DiffFile[] {
  return parseGitDiffEvidenceForScope(diff, 'all');
}

function ChangedFile({ file, first }: { file: DiffFile; first: boolean }) {
  const [open, setOpen] = useState(first);
  const id = useId();
  const cut = file.path.lastIndexOf('/') + 1;
  return (
    <div className="tm-chat-file">
      <OpenLine className="tm-chat-file__head" open={open} onToggle={() => setOpen(!open)} controls={id}>
        <span className="tm-chat-line__words"><span className="tm-chat-file__folder">{file.path.slice(0, cut)}</span>{file.path.slice(cut)}</span>
        <span className="tm-chat-file__counts">
          {file.additions ? <span className="tm-chat-plus">+{file.additions}</span> : null}
          {file.deletions ? <span className="tm-chat-minus">−{file.deletions}</span> : null}
        </span>
      </OpenLine>
      <div id={id} hidden={!open}>{open ? <FileLines file={file} /> : null}</div>
    </div>
  );
}

function FileLines({ file }: { file: DiffFile }) {
  const lines = useMemo(() => file.blocks.flatMap((block) => block.lines).filter((line) => line.kind !== 'meta'), [file]);
  const tokens = useDiffSyntax(file.path, lines);
  if (lines.length === 0) return <p className="tm-chat-end__detail">No lines to show.</p>;
  return (
    <div className="tm-chat-diff" tabIndex={0} role="group" aria-label={`Changes in ${file.path}`}>
      {lines.map((line, index) => (line.kind === 'hunk'
        ? (index ? <div key={index} className="tm-chat-diff__gap" aria-hidden="true" /> : null)
        : <Line key={index} line={line} tokens={tokens[index]} />))}
    </div>
  );
}

function Line({ line, tokens }: { line: DiffLine; tokens?: TokenLine }) {
  return (
    <div data-kind={line.kind}>
      <span>{line.newLine ?? line.oldLine ?? ''}</span>
      <span>{line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '−' : ''}</span>
      <SyntaxCode text={diffLineCode(line)} tokens={tokens} kind={line.kind} />
    </div>
  );
}
