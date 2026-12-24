import { staticMarkupWithHost as renderToStaticMarkup } from '../../testSupport/hostTestKit';
import { describe, expect, it, vi } from 'vitest';
import type {
  DiscourseAgentJobRecord,
  DiscourseConversationAggregateRecord,
  DiscourseResponseWaveRecord
} from '../../shared/discourse';
import { DiscourseResponseGroup } from './DiscourseResponseGroup';

describe('DiscourseResponseGroup', () => {
  it('presents an acknowledged stop without offering duplicate cancellation', () => {
    const wave = {
      id: 'wave-1',
      status: 'STOPPING',
      assignments: [{ displayNameSnapshot: 'Lead' }],
      dispatchGate: {
        status: 'READY',
        previewFingerprint: 'preview-1',
        confirmedAtRevision: 1
      }
    } as DiscourseResponseWaveRecord;
    const job = {
      id: 'job-1',
      waveId: wave.id,
      status: 'CANCEL_REQUESTED',
      assignment: { displayNameSnapshot: 'Lead', model: 'gpt-test' }
    } as DiscourseAgentJobRecord;
    const aggregate = {
      waves: [wave],
      jobs: [job]
    } as unknown as DiscourseConversationAggregateRecord;

    const html = renderToStaticMarkup(
      <DiscourseResponseGroup
        aggregate={aggregate}
        wave={wave}
        streamDrafts={{}}
        onStop={vi.fn()}
        onConfirm={vi.fn()}
        onRetry={vi.fn()}
      />
    );

    expect(html).toContain('Stopping…');
    expect(html).not.toContain('<button');
  });
});
