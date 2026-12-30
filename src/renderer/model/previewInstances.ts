import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { applicationPreviewStatus, type ApplicationPreviewStatusView } from './applicationPreviewStatus';

export interface ShownPreview { instance: ApplicationPreviewInstance; status: ApplicationPreviewStatusView }

/** The previews that hold what the person searches for, by what they are to them: running, in need of a look, or stopped. */
export function previewGroups(instances: readonly ApplicationPreviewInstance[], query: string): { running: ShownPreview[]; looks: ShownPreview[]; stopped: ShownPreview[] } {
  const search = query.trim().toLocaleLowerCase();
  const groups = { running: [] as ShownPreview[], looks: [] as ShownPreview[], stopped: [] as ShownPreview[] };
  for (const instance of instances) {
    const status = applicationPreviewStatus(instance.status, instance.approvalPending);
    const words = [instance.title, instance.kind, instance.repositoryName, instance.branch, instance.projectDirectory, instance.status.name, status.label];
    if (words.join(' ').toLocaleLowerCase().includes(search)) (status.active ? groups.running : status.needsAttention ? groups.looks : groups.stopped).push({ instance, status });
  }
  return groups;
}
