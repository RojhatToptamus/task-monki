import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VerifiedAgentTurnAttachment } from '../AgentAttachmentDelivery';
import { prepareCodexAttachmentDelivery } from './CodexAttachmentDelivery';

describe('Codex attachment delivery', () => {
  it('names every file with its path and shows a picture on every turn that has it', () => {
    const text = attachment('text-1', 0, 'text', 'notes.txt');
    const image = attachment('image-1', 1, 'image', 'reference.png');
    const prepared = prepareCodexAttachmentDelivery({ prompt: 'Use both references.', attachments: [text, image] });
    expect(prepared.prompt.startsWith('Use both references.\n\n[From Task Monki: ')).toBe(true);
    expect(prepared.prompt).toContain(`"notes.txt": ${text.path}\n"reference.png": ${image.path}`);
    expect(prepared.localImagePaths).toEqual([image.path]);
    expect(prepared.submissions).toEqual([
      expect.objectContaining({ attachmentId: text.attachmentId, transport: 'managed-path' }),
      expect.objectContaining({ attachmentId: image.attachmentId, transport: 'native-image' })
    ]);
    expect(prepareCodexAttachmentDelivery({ prompt: 'Go on.', attachments: [] })).toEqual({ prompt: 'Go on.', localImagePaths: [], submissions: [] });
  });
});

function attachment(
  attachmentId: string,
  ordinal: number,
  kind: 'image' | 'text',
  displayName: string
): VerifiedAgentTurnAttachment {
  return {
    attachmentId,
    ordinal,
    displayName,
    kind,
    mediaType: kind === 'image' ? 'image/png' : 'text/plain',
    byteCount: 12,
    sha256: 'a'.repeat(64),
    path: path.join(
      path.parse(process.cwd()).root,
      'task-monki',
      'attachments',
      'tasks',
      'task-1',
      displayName
    ),
    verifiedAt: '2026-08-29T10:00:00.000Z'
  };
}
