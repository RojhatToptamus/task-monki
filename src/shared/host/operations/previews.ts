import type { ConfigurationBindingsInspection, LogOptions, LogResult, PreviewStatus, StopOptions } from 'previewhost';
import type { RemotePreviewAttemptInput, RemotePreviewChoiceInput, RemotePreviewConfigurationInput, RemotePreviewDataInput, RemotePreviewFileInput, RemotePreviewJobInput, RemotePreviewLogInput, RemotePreviewSaveInput, RemotePreviewStopInput, TaskInput } from './remoteInputs';
import { command, none, object, query } from './spec';
import type { ApplicationPreviewAttemptRequest, ApplicationPreviewConfigurationRequest, ApplicationPreviewInstance, ApplicationPreviewRecommendation, ApplicationPreviewRequest, ApplicationPreviewSnapshot, PreviewConfigurationFile, PreviewProjectFact } from '../../applicationPreview';

/**
 * Application previews (Previewhost): configuration, runs, logs and data. Through a hub the
 * task's driver runs its preview as This computer's owner runs one, and those who read the
 * repository read it. Each command acts on what Previewhost runs now, so it is live. Connecting a
 * folder of the person's own machine stays This computer's (`connectApplicationPreviewSource`).
 */
export const PREVIEWS_OPERATIONS = {
  readApplicationPreviewFile: query<ApplicationPreviewRequest & { draftId?: string }, { original?: PreviewConfigurationFile; file?: PreviewConfigurationFile; files?: PreviewConfigurationFile[]; previous?: PreviewConfigurationFile; reconciliation?: { text: string; changes: string[]; concealedKeys: string[]; }; }, RemotePreviewFileInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  saveApplicationPreviewFile: command<ApplicationPreviewRequest & { original?: PreviewConfigurationFile; text: string; }, ApplicationPreviewSnapshot, RemotePreviewSaveInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Keeps one of the worktree's two preview files (a change to the worktree, not a picker). */
  chooseApplicationPreviewFile: command<ApplicationPreviewRequest & { keep: PreviewConfigurationFile['name']; files: PreviewConfigurationFile[]; }, ApplicationPreviewSnapshot, RemotePreviewChoiceInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  inspectApplicationPreviewSetup: query<ApplicationPreviewRequest, { projectDirectory: string; recommendations: ApplicationPreviewRecommendation[]; facts: PreviewProjectFact[]; }, TaskInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  listApplicationPreviews: query<void, ApplicationPreviewInstance[]>({ parse: none }),
  connectApplicationPreviewSource: command<ApplicationPreviewRequest & { attemptId?: string; service?: string; directory: string; expected: NonNullable<StopOptions['expected']>; }, ApplicationPreviewSnapshot>({ parse: object('the request') }),
  /**
   * Through a hub, the preview as the team may see it: without the host's addresses, and with
   * a run's approval only where the host lets its driver approve.
   */
  getApplicationPreview: query<ApplicationPreviewRequest, ApplicationPreviewSnapshot, TaskInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  startApplicationPreview: command<ApplicationPreviewRequest, ApplicationPreviewSnapshot, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  startRetainedApplicationPreview: command<ApplicationPreviewRequest, ApplicationPreviewSnapshot, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub, only where the host's policy lets the driver approve its runs. */
  approveApplicationPreview: command<ApplicationPreviewAttemptRequest, void, RemotePreviewAttemptInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  stopApplicationPreview: command<ApplicationPreviewRequest & { expected: NonNullable<StopOptions['expected']>; }, ApplicationPreviewSnapshot, RemotePreviewStopInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  cancelApplicationPreview: command<ApplicationPreviewAttemptRequest, ApplicationPreviewSnapshot, RemotePreviewAttemptInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  openApplicationPreview: command<ApplicationPreviewAttemptRequest & { service?: string; worktreeId?: string; }, { url: string; opened: boolean }>({ parse: object('the request') }),
  /** Through a hub, a run's whole log with its addresses taken out, within a page's budget. */
  readApplicationPreviewLogs: query<ApplicationPreviewAttemptRequest & LogOptions, LogResult & { live?: boolean }, RemotePreviewLogInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  inspectApplicationPreviewConfiguration: query<ApplicationPreviewConfigurationRequest, ConfigurationBindingsInspection, RemotePreviewConfigurationInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  rerunApplicationPreviewJob: command<ApplicationPreviewAttemptRequest & { job: string }, ApplicationPreviewSnapshot, RemotePreviewJobInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  deleteApplicationPreviewData: command<ApplicationPreviewRequest & { expected: { attemptId: string | null; resources: NonNullable<PreviewStatus['data']>['resources']; }; }, ApplicationPreviewSnapshot, RemotePreviewDataInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
} as const;
