import type {
  ConfigurationBindingChange,
  PreviewDescription,
  PreviewStatus,
  SecretRequirement
} from 'previewhost';

/** What the person asks the Preview agent for with one press. */
export const DRAFT_REQUEST = 'Draft a preview configuration for this project.';

export interface PreviewConfigurationFile {
  name: 'preview.yaml' | 'preview.yml';
  text: string;
}
export interface PreviewSourceRequirement {
  service: string;
  declaration: string;
  directory: string;
  connected: boolean;
  missing?: boolean;
  /** The folder, where links lead (or its nearest folder that exists), is outside the task's worktree. */
  outsideWorktree?: true;
}
/**
 * Whether a secret a run names can be bound there: `repository` where the task's repository record
 * lends it when the run starts, so nothing waits on it here.
 */
export type PreviewSecretAvailability = SecretRequirement & {
  availability: 'available' | 'repository' | 'missing' | 'locked' | 'new' | 'unavailable';
};
export interface PreviewFolderImpact {
  job: string;
  directory: string;
  previews: string[];
}
export interface PreviewRequirements {
  storage?: { services: string[]; state: 'new' | 'locked' | 'unlocked' };
  description?: PreviewDescription;
  secrets: PreviewSecretAvailability[];
  connections: string[];
  sources: PreviewSourceRequirement[];
}
export interface PreviewDiagnosis {
  attemptId: string;
  service?: string;
  title: string;
  summary: string;
  action:
    | 'agent'
    | 'task-agent'
    | 'install'
    | 'command'
    | 'readiness'
    | 'secrets'
    | 'source'
    | 'docker'
    | 'cleanup'
    | 'image'
    | 'logs';
  actionLabel: string;
  observed: string;
  unknown: string;
  excerpt?: string;
  command?: string;
}

export interface ApplicationPreviewSnapshot {
  name: string;
  /** Canonical worktree root, matching runtime-resolved source paths in review. */
  projectDirectory?: string;
  hasConfigurationFile: boolean;
  configurationChanged?: boolean;
  /** Exact-source attempts belong to Design publication and cannot be edited in place. */
  designAttempts?: string[];
  status?: PreviewStatus;
  approval?: {
    attemptId: string;
    description: PreviewDescription;
    secrets: PreviewSecretAvailability[];
    affected?: PreviewFolderImpact[];
  };
  restartReview?: {
    id: string;
    description: PreviewDescription;
    affected: PreviewFolderImpact[];
  };
  requirements?: PreviewRequirements;
  fileSources?: PreviewSourceRequirement[];
  diagnosis?: PreviewDiagnosis;
  canRestore?: boolean;
  restoredRun?: boolean;
  configurationError?: string;
  /**
   * A runner's preview as its team reads it through the hub: a run the runner canceled
   * because it could not approve it, and why. A runner that runs no preview for the task, or a task
   * with no worktree there, answers `none`.
   */
  shared?: { none: boolean; stopped?: { attemptId: string; reason: string } };
}
export interface ApplicationPreviewInstance {
  taskId: string;
  worktreeId: string;
  isCurrentWorktree: boolean;
  title: string;
  kind: 'task' | 'design';
  repositoryName: string;
  branch: string;
  projectDirectory: string;
  status: PreviewStatus;
  approvalPending: boolean;
}
export interface ApplicationPreviewRequest {
  taskId: string;
}
export interface ApplicationPreviewAttemptRequest
  extends ApplicationPreviewRequest {
  attemptId: string;
}
export interface ApplicationPreviewConfigurationRequest
  extends ApplicationPreviewAttemptRequest {
  changes: ConfigurationBindingChange[];
}
export interface ApplicationPreviewRecommendation {
  type: 'static';
  directory: string;
  explanation: string;
}
/** One thing the project files say about running it; `source` is the file it came from. */
export interface PreviewProjectFact {
  label: 'Application' | 'Dependencies' | 'Environment' | 'Services';
  detail: string;
  source: string;
}
