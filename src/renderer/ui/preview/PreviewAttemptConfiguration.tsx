import { useEffect, useMemo, useState } from 'react';
import type { AttemptSummary, ConfigurationBindingsInspection, PreviewStatus } from 'previewhost';
import type { OpenTargetRef } from '../../../shared/contracts';
import { previewRunRows } from '../../model/applicationPreviewRuns';
import { configurationOverview, describedEntries, describedSecrets } from '../../model/previewConfigurationModel';
import { ConfigurationGroups, EntryRow } from './ApplicationConfiguration';
import { message, ServiceState } from './previewPresentation';
import { SourceFolderActions } from './PreviewSourceFolder';
import { useHost } from '../hostContext';
import { Button } from '../../parts/Button';
import { Line } from '../../parts/Line';
import { Notice } from '../../parts/Notice';
import { RowsSkeleton, Skeleton } from '../../parts/Skeleton';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';

/** The configuration one run started with, read-only, in the same groups and rows as the file view. */
export function PreviewAttemptConfiguration({ taskId, attempt, status, projectDirectory, onBack }: {
  taskId: string;
  attempt: AttemptSummary;
  status?: PreviewStatus;
  projectDirectory?: string;
  onBack(): void;
}) {
  const { ops } = useHost();
  const [inspection, setInspection] = useState<ConfigurationBindingsInspection>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let disposed = false;
    setInspection(undefined);
    setError(undefined);
    ops.inspectApplicationPreviewConfiguration({ taskId, attemptId: attempt.id, changes: [] }).then(
      (value) => {
        if (!disposed) setInspection(value);
      },
      (cause) => {
        if (!disposed) setError(message(cause));
      }
    );
    return () => {
      disposed = true;
    };
  }, [taskId, attempt.id]);
  const overview = useMemo(
    () => (inspection ? configurationOverview(describedEntries(inspection.description), describedSecrets(inspection.description)) : undefined),
    [inspection]
  );
  const run = previewRunRows(status, false).find((row) => row.attempt.id === attempt.id);
  const sourceTargets = Object.fromEntries(
    attempt.sources.map((source, sourceIndex): [string, OpenTargetRef] => [source, { type: 'previewSource', taskId, attemptId: attempt.id, sourceIndex }])
  );
  return (
    <Stack label="Configuration used for this run">
      <Line tools end={<Button onPress={onBack}>Back to preview.yaml</Button>}>
        <Text role="name">Run configuration</Text>
        <Text role="note" lines={1}>{run ? `${run.time}, ${run.outcome.toLowerCase()}, read-only` : 'read-only'}</Text>
      </Line>
      <Notice>{error}</Notice>
      {!inspection && !error ? <Skeleton><RowsSkeleton lines={2} /></Skeleton> : null}
      {overview ? (
        <ConfigurationGroups
          overview={overview}
          projectDirectory={projectDirectory}
          entry={(entry) => {
            const outcome = attempt.services?.[entry.id];
            return <EntryRow key={entry.id} entry={entry} projectDirectory={projectDirectory} state={outcome ? <ServiceState service={outcome} /> : undefined} />;
          }}
          folderEnd={(path) => (sourceTargets[path] ? <SourceFolderActions source={path} target={sourceTargets[path]!} /> : null)}
        />
      ) : null}
    </Stack>
  );
}
