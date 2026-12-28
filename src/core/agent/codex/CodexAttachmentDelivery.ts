import { attachedFiles } from '../../chat/chatFiles';
import type { AttachmentSubmissionCandidate, VerifiedAgentTurnAttachment } from '../AgentAttachmentDelivery';

export interface PreparedCodexAttachmentDelivery {
  prompt: string;
  localImagePaths: string[];
  submissions: AttachmentSubmissionCandidate[];
}

/** Names every file of the message with its path, and shows the pictures as pictures too. */
export function prepareCodexAttachmentDelivery(input: {
  prompt: string;
  attachments: readonly VerifiedAgentTurnAttachment[];
}): PreparedCodexAttachmentDelivery {
  const { prompt, attachments } = input;
  return {
    prompt: attachments.length ? `${prompt}\n\n${attachedFiles(attachments)}` : prompt,
    localImagePaths: attachments.filter((file) => file.kind === 'image').map((file) => file.path),
    submissions: attachments.map(({ attachmentId, ordinal, kind, mediaType, byteCount, sha256, verifiedAt }) => ({
      attachmentId, ordinal, kind, mediaType, byteCount, sha256, transport: kind === 'image' ? 'native-image' : 'managed-path', verifiedAt
    }))
  };
}
