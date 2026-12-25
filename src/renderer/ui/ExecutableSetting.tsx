import { useEffect, useState, type ReactNode } from 'react';
import type { ExternalToolId, ExternalToolProbeResult, TestExternalToolRequest } from '../../shared/contracts';
import { buildExecutableTestRequest, selectExecutableDisplayStatus } from '../model/executableSettings';
import type { SettingFact } from '../model/toolFacts';
import { SettingsRow } from './SettingsPane';
import { Bone } from './Skeleton';
import { ActionButton, useAction } from './useAction';
import { failureMessage } from './ErrorDetail';

/**
 * An executable's row (DESIGN.md 10, settings row): its name and what was found under it, and at the
 * right how it is found, Auto or a named path (Custom), saved explicitly. A tool takes a Test, whose
 * result stands in the row's line until the path changes; an agent's executable is checked by its
 * own login.
 */
export function ExecutableSetting({
  title,
  fact,
  label,
  value,
  test,
  install,
  onSetPath
}: {
  title: string;
  /** What its check found: the version, "Not found" or "Could not run". */
  fact?: SettingFact | undefined;
  /** Its controls' accessible name, such as "Git executable". */
  label: string;
  value: string | null;
  /** A tool's Test, and what its last check found. */
  test?: { tool: ExternalToolId; status?: ExternalToolProbeResult; run(input: TestExternalToolRequest): Promise<ExternalToolProbeResult> };
  /** The step for one that is missing. */
  install?: ReactNode;
  onSetPath(path: string | null): void;
}) {
  const savedPath = value ?? '';
  const [mode, setMode] = useState<'auto' | 'custom'>(savedPath ? 'custom' : 'auto');
  const [draftPath, setDraftPath] = useState(savedPath);
  const testing = useAction();
  const [testResult, setTestResult] = useState<ExternalToolProbeResult>();
  const [feedback, setFeedback] = useState<ExecutableTestFeedback>();

  useEffect(() => {
    setMode(savedPath ? 'custom' : 'auto');
    setDraftPath(savedPath);
    setTestResult(undefined);
    setFeedback(undefined);
  }, [savedPath]);

  const normalizedDraft = draftPath.trim();
  const pendingPath = mode === 'auto' ? null : normalizedDraft;
  const canSave =
    (mode === 'auto' && value !== null) ||
    (mode === 'custom' && Boolean(normalizedDraft) && normalizedDraft !== savedPath);
  const resolvedPath = selectExecutableDisplayStatus(test?.status, testResult)?.resolvedPath;

  // A test that could not run failed too: its result is the row's line, until the path changes.
  const runTest = async (run: NonNullable<typeof test>) => {
    setFeedback(undefined);
    try {
      const result = await run.run(buildExecutableTestRequest(run.tool, mode, draftPath));
      setTestResult(result);
      setFeedback(result.status === 'ok' ? { state: 'passed' } : { state: 'failed', message: result.error ?? 'Not found' });
    } catch (caught) {
      setTestResult(undefined);
      setFeedback({ state: 'failed', message: failureMessage(caught, 'Could not run') });
    }
  };

  // The row's one line: a test under way once it lasts, the last test's result while it stands, else what was found and where.
  const line = testing.state().pending ? <span role="status">Testing…</span> : feedback ? (
    <span className={feedback.state === 'failed' ? 'tm-settings__description--blocked' : undefined} role={feedback.state === 'failed' ? 'alert' : 'status'}>
      {feedback.state === 'passed' ? 'Test passed' : `Test failed: ${feedback.message}`}
    </span>
  ) : fact || resolvedPath ? (
    <span className="tm-fact-line">
      {fact ? <span className={fact.blocked ? 'tm-settings__description--blocked' : undefined} title={fact.title}>{fact.text}</span> : null}
      {resolvedPath ? <span className="tm-settings__path" title={resolvedPath}>{resolvedPath}</span> : null}
    </span>
  ) : test ? <Bone size="medium" /> : undefined;

  return (
    <SettingsRow label={title} {...(line ? { description: line } : {})}>
      <div className="tm-settings__steps tm-settings__steps--wrap">
        <select
          className="tm-settings__select tm-settings__select--compact"
          value={mode}
          aria-label={`${label} mode`}
          onChange={(event) => {
            const nextMode = event.target.value === 'custom' ? 'custom' : 'auto';
            setMode(nextMode);
            setTestResult(undefined);
            setFeedback(undefined);
            if (nextMode === 'auto') setDraftPath('');
          }}
        >
          <option value="auto">Auto</option>
          <option value="custom">Custom</option>
        </select>
        {mode === 'custom' ? (
          <input
            className="tm-settings__input"
            value={draftPath}
            placeholder="/path/to/executable"
            aria-label={`${label} path`}
            onChange={(event) => {
              setDraftPath(event.target.value);
              setTestResult(undefined);
              setFeedback(undefined);
            }}
          />
        ) : null}
        {canSave ? <button type="button" className="primary-button" onClick={() => onSetPath(pendingPath)}>Save</button> : null}
        {test ? (
          <ActionButton action={testing} className="outline-button" label="Test" onRun={() => runTest(test)} />
        ) : null}
        {install}
      </div>
    </SettingsRow>
  );
}

type ExecutableTestFeedback =
  | { state: 'passed' }
  | { state: 'failed'; message: string };
