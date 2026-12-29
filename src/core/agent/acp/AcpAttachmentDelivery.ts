import type { AgentModel } from '../../../shared/agent';
import { UserFacingError } from '../../../shared/userFacingError';
import { attachedFiles } from '../../chat/chatFiles';
import {
  assertModelSupportsAttachments,
  nameAttachmentPaths,
  type AttachmentName,
  verifyAgentTurnAttachments,
  type AgentTurnAttachment,
  type AttachmentSubmissionCandidate
} from '../AgentAttachmentDelivery';
import type {
  AcpContentBlock,
  AcpInitializeResponse,
  AcpJsonRpcMessage
} from './AcpProtocol';
import {
  acpImageInputSupport,
  type AcpRuntimeProfile
} from './AcpRuntimeProfiles';
import { CLIENT_TOOL_ENV_PREFIX } from '../clientTools/ClientToolContract';

const REDACTED_ATTACHMENT_CONTENT = '[REDACTED TASK MONKI ATTACHMENT CONTENT]';
const REDACTED_CLIENT_TOOL_VALUE = '[REDACTED TASK MONKI CLIENT TOOL VALUE]';

export interface PreparedAcpAttachmentDelivery {
  prompt: AcpContentBlock[];
  submissionCandidates: AttachmentSubmissionCandidate[];
}

export function assertAcpAttachmentsSupported(input: {
  profile: AcpRuntimeProfile;
  initialize?: AcpInitializeResponse;
  runtimeVersion?: string;
  model: AgentModel;
  attachments: readonly Pick<
    AgentTurnAttachment,
    'kind' | 'mediaType'
  >[];
}): void {
  if (input.attachments.length === 0) return;
  const images = input.attachments.filter(
    (attachment) => attachment.kind === 'image'
  );
  if (images.length > 0) {
    const support = acpImageInputSupport({
      profile: input.profile,
      promptCapabilities:
        input.initialize?.agentCapabilities.promptCapabilities,
      runtimeVersion: input.runtimeVersion,
      modelId: input.model.model
    });
    if (!support.enabled) {
      throw new UserFacingError(
        support.unavailableReason ??
          `${input.profile.descriptor.displayName} has no qualified ACP image input.`
      );
    }
    const mediaTypes = support.mediaTypes;
    if (!mediaTypes) {
      throw new UserFacingError(
        `${input.profile.descriptor.displayName} did not provide an image transport for this model.`
      );
    }
    const unsupported = images.find(
      (attachment) => !mediaTypes.includes(attachment.mediaType)
    );
    if (unsupported) {
      throw new UserFacingError(
        `${input.profile.descriptor.displayName} ${input.model.displayName} accepts ${mediaTypes.join(', ')} images through this native path, not ${unsupported.mediaType}.`
      );
    }
  }
  assertModelSupportsAttachments(input.model, input.attachments);
}

export async function prepareAcpAttachmentDelivery(input: {
  profile: AcpRuntimeProfile;
  initialize?: AcpInitializeResponse;
  runtimeVersion?: string;
  model: AgentModel;
  prompt: string;
  attachments: readonly AgentTurnAttachment[];
  /** For an agent that opens no file: it sees the pictures, and its words name what was sent. */
  picturesOnly?: boolean;
}): Promise<PreparedAcpAttachmentDelivery> {
  assertAcpAttachmentsSupported(input);
  const text = promptText(input.profile, input.prompt);
  if (input.attachments.length === 0) {
    return { prompt: [{ type: 'text', text }], submissionCandidates: [] };
  }
  const attachments = await verifyAgentTurnAttachments(input.attachments, {
    includeBytes: (attachment) => attachment.kind === 'image'
  });
  // Every file by its path, so the agent can open it again whenever it needs it. A picture is shown to it as well.
  const pictures = attachments.flatMap((file): AcpContentBlock[] => file.bytes
    ? [{ type: 'image', data: Buffer.from(file.bytes).toString('base64'), mimeType: file.mediaType }] : []);
  return {
    prompt: [{ type: 'text', text }, ...(input.picturesOnly ? [] : [{ type: 'text' as const, text: attachedFiles(attachments) }]), ...pictures],
    submissionCandidates: attachments.map(({ attachmentId, ordinal, kind, mediaType, byteCount, sha256, verifiedAt }) => ({
      attachmentId, ordinal, kind, mediaType, byteCount, sha256, transport: kind === 'image' ? 'native-image' : 'managed-path', verifiedAt
    }))
  };
}

/** The person's words, and never a slash command where the agent would end the turn while the command works on. */
function promptText(profile: AcpRuntimeProfile, prompt: string): string {
  return profile.slashCommandsOutliveTurn && /^\s*\//u.test(prompt) ? `The person wrote:\n${prompt}` : prompt;
}

/** Removes Task Monki-managed bytes before provider payloads reach journals or events. */
export function sanitizeAcpAttachmentContent<T>(value: T, nameOf?: AttachmentName | 'KEEP_PATHS'): T {
  return sanitizeValue(value, nameOf === 'KEEP_PATHS' ? (text) => text : (text) => nameAttachmentPaths(text, nameOf)) as T;
}

function sanitizeValue(value: unknown, clean: (text: string) => string): unknown {
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, clean));
  if (!isRecord(value)) {
    return typeof value === 'string' ? clean(value) : value;
  }
  if (
    typeof value.name === 'string' &&
    value.name.startsWith(CLIENT_TOOL_ENV_PREFIX) &&
    typeof value.value === 'string'
  ) {
    return { ...value, value: REDACTED_CLIENT_TOOL_VALUE };
  }
  if (value.type === 'image' && typeof value.data === 'string') {
    return { ...value, data: REDACTED_ATTACHMENT_CONTENT };
  }
  if (value.type === 'resource' && isRecord(value.resource)) {
    return {
      ...value,
      resource: {
        ...value.resource,
        ...(typeof value.resource.text === 'string'
          ? { text: REDACTED_ATTACHMENT_CONTENT }
          : {}),
        ...(typeof value.resource.blob === 'string'
          ? { blob: REDACTED_ATTACHMENT_CONTENT }
          : {})
      }
    };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, sanitizeValue(entry, clean)])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
