export const ATTACHMENT_MAX_COUNT = 10;
/** What stands for the path of a file that the person attached, wherever an agent names it. */
export const ATTACHMENT_PATH_OMITTED = '[Task Monki managed attachment path omitted]';
export const ATTACHMENT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const ATTACHMENT_MAX_IMAGE_MEGAPIXELS = 16;
export const ATTACHMENT_MAX_IMAGE_PIXELS = ATTACHMENT_MAX_IMAGE_MEGAPIXELS * 1_000_000;
export const ATTACHMENT_MAX_CLIPBOARD_IMAGE_PIXELS = 12_000_000;
export const ATTACHMENT_DEFAULT_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024;

const ATTACHMENT_CLIENT_TOKEN = /^[A-Za-z0-9_-]{16,128}$/u;

export const ATTACHMENT_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;

export const ATTACHMENT_TEXT_EXTENSIONS = [
  '.c',
  '.cc',
  '.clj',
  '.cljs',
  '.cmake',
  '.cjs',
  '.conf',
  '.cpp',
  '.cs',
  '.cts',
  '.css',
  '.csv',
  '.dart',
  '.ex',
  '.exs',
  '.fs',
  '.fsx',
  '.go',
  '.graphql',
  '.gql',
  '.h',
  '.hpp',
  '.hs',
  '.html',
  '.htm',
  '.ini',
  '.java',
  '.js',
  '.json',
  '.jsx',
  '.kt',
  '.kts',
  '.less',
  '.lock',
  '.log',
  '.lua',
  '.m',
  '.md',
  '.markdown',
  '.mjs',
  '.mm',
  '.mts',
  '.php',
  '.pl',
  '.proto',
  '.properties',
  '.ps1',
  '.py',
  '.r',
  '.rb',
  '.rs',
  '.sass',
  '.scala',
  '.scss',
  '.sh',
  '.sol',
  '.sql',
  '.svelte',
  '.svg',
  '.swift',
  '.tex',
  '.text',
  '.toml',
  '.ts',
  '.tsx',
  '.txt',
  '.vue',
  '.xml',
  '.yaml',
  '.yml',
  '.zig',
  '.zsh'
] as const;

export const ATTACHMENT_TEXT_FILENAMES = [
  '.editorconfig',
  '.eslintignore',
  '.eslintrc',
  '.gitignore',
  '.prettierignore',
  '.prettierrc',
  'Brewfile',
  'CMakeLists.txt',
  'Dockerfile',
  'Gemfile',
  'LICENSE',
  'Makefile',
  'Procfile',
  'README'
] as const;

export const ATTACHMENT_BLOCKED_FILENAMES = [
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'credentials.json',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
  'service-account.json',
  'serviceaccount.json'
] as const;

/**
 * `file` is every other file, such as a PDF, and text that is too large to send. The app never looks into one:
 * the agent gets its path, and reads what it needs.
 */
export type AttachmentKind = 'image' | 'text' | 'file';

/** The file is gone from the app's folder, or it is not the one that the person gave any more. */
export type AttachmentFault = 'MISSING' | 'DAMAGED';
export const ATTACHMENT_FAULT_WORDS: Readonly<Record<AttachmentFault, string>> = { MISSING: 'Missing', DAMAGED: 'Damaged' };

export interface AttachmentDescriptor {
  id: string;
  ordinal: number;
  displayName: string;
  kind: AttachmentKind;
  mediaType: string;
  byteCount: number;
  sha256: string;
  createdAt: string;
}

export interface StagedAttachmentRecord extends AttachmentDescriptor {
  draftId: string;
  /**
   * Opaque idempotency key. Core creates one for trusted internal callers that
   * do not cross a retryable renderer transport.
   */
  clientToken?: string;
}

export interface TaskAttachmentRecord extends AttachmentDescriptor {
  taskId: string;
  /** What is wrong with the file on the disk, as the host sees it now. Never stored. */
  fault?: AttachmentFault;
}

export interface AttachmentDraftSnapshot {
  id: string;
  attachments: StagedAttachmentRecord[];
  createdAt: string;
  updatedAt: string;
}

/** Exact path-free attachment selection stored before provider submission. */
export interface AgentAttachmentSelection {
  attachmentId: string;
  ordinal: number;
  kind: AttachmentKind;
  mediaType: string;
  byteCount: number;
  sha256: string;
}

/** Provider-native delivery mechanism retained as evidence. */
export type AttachmentTransport =
  | 'native-image'
  | 'native-file'
  | 'embedded-resource'
  | 'managed-path';

/** Small provider admission identity. ACP has no provider turn acknowledgement. */
export interface AttachmentDeliveryCorrelation {
  kind: 'provider-turn' | 'provider-message' | 'client-request';
  id: string;
}

/** Durable evidence recorded after the provider accepted a turn or review start. */
export interface AttachmentSubmissionRecord extends AgentAttachmentSelection {
  transport: AttachmentTransport;
  verifiedAt: string;
  correlation: AttachmentDeliveryCorrelation;
  submittedAt: string;
}

export interface StageAttachmentBytesInput {
  draftId: string;
  clientToken?: string;
  displayName: string;
  bytes: Uint8Array;
  /** Browser-reported hint only. Admission is based on the name and bytes. */
  declaredMediaType?: string;
}

export interface StageTaskAttachmentBatchRequest {
  attachments: Array<{
    clientToken: string;
    displayName: string;
    declaredMediaType?: string;
    bytes: ArrayBuffer;
  }>;
}

export interface DiscardTaskAttachmentDraftRequest {
  draftId: string;
}

export interface ReadTaskAttachmentRequest {
  draftId?: string;
  attachmentId: string;
}

export interface ReadDraftAttachmentRequest {
  draftId: string;
  attachmentId: string;
}

export interface ClipboardAttachmentImage {
  displayName: string;
  mediaType: string;
  bytes: ArrayBuffer;
}

export interface AttachmentContent {
  attachmentId: string;
  displayName: string;
  kind: AttachmentKind;
  mediaType: string;
  byteCount: number;
  bytes: ArrayBuffer;
}

/** A name that promises secrets. Such a file is never attached. */
export function isSecretFileName(fileName: string): boolean {
  const name = fileName.normalize('NFC').toLocaleLowerCase('en-US');
  return name === '.env' || name.startsWith('.env.') || (ATTACHMENT_BLOCKED_FILENAMES as readonly string[]).includes(name);
}

export function attachmentKind(fileName: string, byteCount: number): AttachmentKind {
  const name = fileName.normalize('NFC').toLocaleLowerCase('en-US');
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  if ((ATTACHMENT_IMAGE_EXTENSIONS as readonly string[]).includes(extension)) return 'image';
  const text = ATTACHMENT_TEXT_FILENAMES.some((candidate) => candidate.toLocaleLowerCase('en-US') === name) ||
    (ATTACHMENT_TEXT_EXTENSIONS as readonly string[]).includes(extension);
  return text && byteCount <= ATTACHMENT_MAX_TEXT_BYTES ? 'text' : 'file';
}

export function attachmentMaxBytes(kind: AttachmentKind): number {
  return kind === 'image' ? ATTACHMENT_MAX_IMAGE_BYTES : kind === 'text' ? ATTACHMENT_MAX_TEXT_BYTES : ATTACHMENT_MAX_TOTAL_BYTES;
}

/** What a list says a file is: "Image", "Text", or its ending, such as "PDF". */
export function attachmentKindWords(attachment: { kind: AttachmentKind; displayName: string }): string {
  if (attachment.kind !== 'file') return attachment.kind === 'image' ? 'Image' : 'Text';
  return /\.([A-Za-z0-9]{1,8})$/u.exec(attachment.displayName)?.[1]?.toLocaleUpperCase('en-US') ?? 'File';
}

export function isAttachmentClientToken(value: unknown): value is string {
  return typeof value === 'string' && ATTACHMENT_CLIENT_TOKEN.test(value);
}
