import type { PreviewRuntime } from 'previewhost';
import { command, none, object, optionalObject, query } from './spec';

type Vault = PreviewRuntime['keystore'];

/**
 * The preview secrets keystore (Previewhost). This computer only: no value is ever read back, and
 * the development host refuses these.
 */
export const SECRETS_OPERATIONS = {
  getPreviewSecretsStatus: query<void, Awaited<ReturnType<Vault['status']>>>({ parse: none }),
  listPreviewSecrets: query<{ query?: string; after?: string } | undefined, { ids: string[]; next?: string; usage: Record<string, string[]> }>({ parse: optionalObject('the request') }),
  hasPreviewSecret: query<{ id: string }, boolean>({ parse: object('the request') }),
  unlockPreviewSecrets: command<Parameters<Vault['unlock']>[0], Awaited<ReturnType<Vault['unlock']>>>({ parse: object('the request') }),
  lockPreviewSecrets: command<void, void>({ parse: none }),
  rememberPreviewSecretsUnlock: command<void, void>({ parse: none }),
  forgetPreviewSecretsUnlock: command<void, void>({ parse: none }),
  createPreviewSecret: command<{ id: string; value: string }, void>({ parse: object('the request') }),
  updatePreviewSecret: command<{ id: string; value: string }, boolean>({ parse: object('the request') }),
  removePreviewSecret: command<{ id: string }, void>({ parse: object('the request') })
} as const;

/** What the service calls each secrets operation, on its keystore facade. */
export const PREVIEW_SECRETS_METHODS = {
  getPreviewSecretsStatus: 'status',
  listPreviewSecrets: 'list',
  hasPreviewSecret: 'has',
  unlockPreviewSecrets: 'unlock',
  lockPreviewSecrets: 'lock',
  rememberPreviewSecretsUnlock: 'remember',
  forgetPreviewSecretsUnlock: 'forget',
  createPreviewSecret: 'create',
  updatePreviewSecret: 'update',
  removePreviewSecret: 'remove'
} as const satisfies Record<keyof typeof SECRETS_OPERATIONS, string>;
