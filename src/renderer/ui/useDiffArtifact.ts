import { useEffect, useMemo, useState } from 'react';
import type { ArtifactDescriptor } from '../../shared/contracts';
import { inspectGitDiffEvidence, parseGitDiffEvidenceForScope, type DiffEvidenceScope, type GitDiffEvidenceInspection, type DiffFile } from '../model/diffEvidence';
import { filesThatDiffer } from '../model/revert';
import { runnerAwayWords } from '../model/team';
import { useHost } from './hostContext';
import { useReviewData } from './reviewData';
import { failureMessage } from '../model/failureMessage';
import { keep, kept } from './kept';

type LoadState =
  | { status: 'IDLE' }
  | { status: 'LOADING'; artifactId: string }
  | { status: 'LOADED'; artifactId: string; key: string; text: string }
  | { status: 'FAILED'; artifactId: string; error: string };

export interface DiffArtifactView {
  loading: boolean;
  error?: string;
  /** Unread while its runner is away, said in the runner's away words; read once it is back. */
  away?: string;
  /** No artifact to read: the capture has not happened or was not kept. */
  missing: boolean;
  inspection: GitDiffEvidenceInspection;
  filesByScope: Record<DiffEvidenceScope, DiffFile[]>;
}

const EMPTY_INSPECTION: GitDiffEvidenceInspection = { files: [], completeness: 'COMPLETE' };

/** Reads and parses one captured diff artifact; stale responses for another artifact are ignored. */
export function useDiffArtifact(artifactId: string | undefined, artifacts: readonly ArtifactDescriptor[]): DiffArtifactView {
  const artifact = artifactId ? artifacts.find((candidate) => candidate.id === artifactId) : undefined;
  const [load, setLoad] = useState<LoadState>({ status: 'IDLE' });
  const data = useReviewData();
  const host = useHost();
  const { facts } = host;
  const away = runnerAwayWords({ name: facts.name, ...facts.presence });
  const key = artifact ? `${artifact.id}\u0000${artifact.byteCount}\u0000${artifact.updatedAt}` : undefined;
  // Read as it stands, it is not read again: by another surface, or from a new source, such as a runner come back; a failure is.
  const known = key ? (load.status === 'LOADED' && load.key === key ? load.text : kept<string>(host, `diff ${key}`)) : undefined;
  const held = known !== undefined;
  // Not held, it waits while its runner is away, and is read when the runner is back.
  const waiting = Boolean(artifact && !held && away);

  useEffect(() => {
    let canceled = false;
    if (!artifact) {
      setLoad({ status: 'IDLE' });
      return () => { canceled = true; };
    }
    if (held || waiting) return;
    setLoad({ status: 'LOADING', artifactId: artifact.id });
    void data.readArtifact({ taskId: artifact.taskId, artifactId: artifact.id })
      .then((text) => {
        keep(host, `diff ${key!}`, text);
        if (!canceled) setLoad({ status: 'LOADED', artifactId: artifact.id, key: key!, text });
      })
      .catch((error: unknown) => {
        if (!canceled) setLoad({ status: 'FAILED', artifactId: artifact.id, error: failureMessage(error, 'The changes could not be read.') });
      });
    return () => { canceled = true; };
  }, [host, key, held, waiting, data]);

  const text = known ?? '';
  const inspection = useMemo(() => (text ? inspectGitDiffEvidence(text) : EMPTY_INSPECTION), [text]);
  const filesByScope = useMemo(() => ({
    all: filesThatDiffer(inspection.files),
    committed: text ? parseGitDiffEvidenceForScope(text, 'committed') : [],
    uncommitted: text ? parseGitDiffEvidenceForScope(text, 'uncommitted') : []
  }), [inspection.files, text]);

  return {
    loading: Boolean(artifact) && !waiting && !held && !(load.status === 'FAILED' && load.artifactId === artifact?.id),
    error: !waiting && !held && load.status === 'FAILED' && load.artifactId === artifact?.id ? load.error : undefined,
    ...(waiting ? { away } : {}),
    missing: !artifact,
    inspection,
    filesByScope
  };
}
