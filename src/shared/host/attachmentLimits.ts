import {
  ATTACHMENT_MAX_IMAGE_BYTES,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_TOTAL_BYTES,
  isAttachmentClientToken,
  type StageTaskAttachmentBatchRequest
} from '../attachments';
import { UserFacingError } from '../userFacingError';

export const ATTACHMENT_MAX_OPERATIONS = 2;
export const ATTACHMENT_MAX_IN_FLIGHT_BYTES = 20 * 1024 * 1024;

export class AttachmentLimitError extends UserFacingError {
  constructor() {
    super('Too many attachment operations are in progress. Try again shortly.');
    this.name = 'AttachmentLimitError';
  }
}

/** An attachment batch that breaks the limits; its message is the person's to read. */
export class AttachmentBatchError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentBatchError';
  }
}

export function assertAttachmentBatch(
  input: StageTaskAttachmentBatchRequest
): number {
  if (
    !input ||
    !Array.isArray(input.attachments) ||
    input.attachments.length === 0 ||
    input.attachments.length > ATTACHMENT_MAX_COUNT
  ) {
    throw new AttachmentBatchError('Attachment batch data is invalid.');
  }
  let total = 0;
  for (const attachment of input.attachments) {
    if (
      !isAttachmentClientToken(attachment?.clientToken) ||
      typeof attachment.displayName !== 'string' ||
      Object.prototype.toString.call(attachment.bytes) !== '[object ArrayBuffer]'
    ) {
      throw new AttachmentBatchError('Attachment batch data is invalid.');
    }
    if (attachment.bytes.byteLength > ATTACHMENT_MAX_IMAGE_BYTES) {
      throw new AttachmentBatchError('This attachment is too large.');
    }
    total += attachment.bytes.byteLength;
  }
  if (total > ATTACHMENT_MAX_TOTAL_BYTES) {
    throw new AttachmentBatchError('Attachments exceed the per-task size limit.');
  }
  return total;
}

export class AttachmentOperationGate {
  private operations = 0;
  private bytes = 0;

  async run<T>(reservedBytes: number, operation: () => Promise<T> | T): Promise<T> {
    if (
      !Number.isSafeInteger(reservedBytes) ||
      reservedBytes < 0 ||
      reservedBytes > ATTACHMENT_MAX_IN_FLIGHT_BYTES ||
      this.operations >= ATTACHMENT_MAX_OPERATIONS ||
      this.bytes + reservedBytes > ATTACHMENT_MAX_IN_FLIGHT_BYTES
    ) {
      throw new AttachmentLimitError();
    }
    this.operations += 1;
    this.bytes += reservedBytes;
    try {
      return await operation();
    } finally {
      this.operations -= 1;
      this.bytes -= reservedBytes;
    }
  }
}
