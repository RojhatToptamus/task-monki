/**
 * Setup on a team's repository record: a script that prepares a new worktree before its
 * first turn, and plain environment variables, which the script, the agent's processes and the
 * task's preview runs get. A team has one per repository; owners and admins write it, every member
 * reads it. Its secrets are a part of their own, and write-only.
 */

import type { DomainEvent, WorktreeSetup } from './contracts';

/** One plain variable: members read it, so it holds nothing secret. */
export interface RepositorySetupVariable {
  name: string;
  value: string;
}

/** A repository's setup as the hub keeps it, its routes answer it and a host receives it for one task. */
export interface RepositorySetup {
  /** Run by `/bin/sh -e` in a new worktree; empty when only the environment is set. */
  script: string;
  environment: RepositorySetupVariable[];
}

/** One of a repository's secrets as Settings lists it: its name and when it was set. Nobody reads a value back. */
export interface RepositorySecretName {
  name: string;
  updatedAt: string;
}

/**
 * A repository's setup as Settings reads it: what was saved, and when, empty until someone saves it;
 * and its secrets' names.
 */
export interface RepositorySetupRecord extends RepositorySetup {
  updatedAt?: string;
  secrets: RepositorySecretName[];
}

export const REPOSITORY_SETUP_LIMITS = {
  /** The script's bytes, as UTF-8. */
  scriptBytes: 8 * 1024,
  variables: 50,
  /** Every `NAME=value` together, as UTF-8. */
  environmentBytes: 32 * 1024
} as const;

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/**
 * The variables Task Monki sets itself, which a repository's variables and secrets may not name:
 * Task Monki's own; Git's and the Git host tools', which keep the person's and a
 * loan's credentials from the agent; those a connection's launch sets for its provider (its folder,
 * its key, its gateway); and the host's own a process starts with: its search path, loader, shell
 * start files, user, locale, temporary folder and network proxy. Where one is set anyway, Task
 * Monki's wins.
 */
const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'HOME', 'SSH_ASKPASS', 'GITHUB_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'BROWSER',
  'PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS', 'BASH_ENV', 'ENV', 'USER', 'LANG', 'TMPDIR',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((name) => [name, name.toLowerCase()])
]);
const RESERVED_PREFIXES = [
  'TASK_MONKI_', 'GIT_', 'GH_', 'GLAB_', 'DYLD_',
  'ANTHROPIC_', 'CLAUDE_', 'OPENAI_', 'AZURE_OPENAI_', 'CODEX_', 'OPENCODE_', 'XAI_', 'GROK_'
] as const;

/** Whether Task Monki sets a variable itself (`RESERVED_NAMES`, `RESERVED_PREFIXES`). */
export function isTaskMonkiVariable(name: string): boolean {
  return RESERVED_NAMES.has(name) || RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix));
}

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

/**
 * Why `value` is not a repository's setup, in the words Settings shows, or undefined when it is one:
 * a script within its size, at most 50 variables within 32 KiB in all, each named once as a shell
 * names one, and none of Task Monki's own.
 */
export function repositorySetupProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Setup is a script and its variables.';
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((key) => key !== 'script' && key !== 'environment')) return 'Setup holds only a script and its variables.';
  const { script, environment } = fields;
  if (typeof script !== 'string' || script.includes('\0')) return 'The setup script must be text.';
  if (bytes(script) > REPOSITORY_SETUP_LIMITS.scriptBytes) return 'The setup script is longer than 8 KiB.';
  if (!Array.isArray(environment)) return 'The variables must be a list.';
  if (environment.length > REPOSITORY_SETUP_LIMITS.variables) return 'Setup takes at most 50 variables.';
  const names = new Set<string>();
  let total = 0;
  for (const entry of environment as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'Each variable is a name and a value.';
    const variable = entry as Record<string, unknown>;
    if (Object.keys(variable).some((key) => key !== 'name' && key !== 'value')) return 'Each variable is a name and a value.';
    const { name, value: text } = variable;
    if (typeof name !== 'string' || !VARIABLE_NAME.test(name)) {
      return `${typeof name === 'string' && name ? name : 'A variable'} is not a variable name. Use letters, digits and _, and start with a letter or _.`;
    }
    if (typeof text !== 'string' || text.includes('\0')) return `${name}'s value must be text.`;
    if (isTaskMonkiVariable(name)) return reservedWords(name);
    if (names.has(name)) return `${name} is set twice.`;
    names.add(name);
    total += bytes(`${name}=${text}`);
  }
  if (total > REPOSITORY_SETUP_LIMITS.environmentBytes) return 'The variables are longer than 32 KiB in all.';
  return undefined;
}

export const REPOSITORY_SECRET_LIMITS = {
  secrets: 50,
  /** A value's bytes as UTF-8: Previewhost's own limit. */
  valueBytes: 4096,
  /** A name's characters, so that its keystore id on a runner stays within Previewhost's 128. */
  nameLength: 64
} as const;

/** Why `name` is not a repository secret's name, in the words Settings shows: a variable's rule, within 64 characters. */
export function repositorySecretNameProblem(name: unknown): string | undefined {
  if (typeof name !== 'string' || !VARIABLE_NAME.test(name)) {
    return `${typeof name === 'string' && name ? name : 'A secret'} is not a variable name. Use letters, digits and _, and start with a letter or _.`;
  }
  if (name.length > REPOSITORY_SECRET_LIMITS.nameLength) return `${name} is longer than ${REPOSITORY_SECRET_LIMITS.nameLength} characters.`;
  if (isTaskMonkiVariable(name)) return reservedWords(name);
  return undefined;
}

function reservedWords(name: string): string {
  return `Task Monki sets ${name} itself. Choose another name.`;
}

/** Why a secret's value cannot be kept, as Previewhost keeps one: 1 to 4096 bytes of text. No problem repeats the value. */
function secretValueProblem(name: string, value: unknown): string | undefined {
  if (typeof value !== 'string' || value.includes('\0') || /\p{Cs}/u.test(value)) return `${name}'s value must be text.`;
  if (value.length === 0) return `${name} needs a value.`;
  if (bytes(value) > REPOSITORY_SECRET_LIMITS.valueBytes) return `${name}'s value is longer than 4 KiB.`;
  return undefined;
}

/** Why `value` is not a secret to set, in the words Settings shows, or undefined when it is one. No problem repeats the value. */
export function repositorySecretProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'A secret is a name and a value.';
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((key) => key !== 'name' && key !== 'value')) return 'A secret is a name and a value.';
  return repositorySecretNameProblem(fields.name) ?? secretValueProblem(fields.name as string, fields.value);
}

/** Why a worktree's first turn waits for its setup, or undefined when it does not. */
export function worktreeSetupHold(setup: WorktreeSetup | undefined): string | undefined {
  if (setup?.status === 'RUNNING') return 'Setup is running.';
  if (setup?.status === 'FAILED') return 'Setup failed. Run it again, or start without setup.';
  return undefined;
}

/**
 * Why `personId`'s start that waited for the worktree's setup did not go, as the host
 * recorded it, until that setup runs again. `events` in the order they were received.
 */
export function droppedStartReason(
  events: readonly Pick<DomainEvent, 'type' | 'worktreeId' | 'actor' | 'payload'>[], worktreeId: string, personId: string | undefined
): string | undefined {
  let reason: string | undefined;
  for (const event of events) {
    if (event.worktreeId !== worktreeId) continue;
    if (event.type === 'WORKTREE_SETUP_STARTED') reason = undefined;
    if (event.type === 'START_DROPPED' && event.actor?.kind === 'PERSON' && event.actor.personId === personId) {
      const said = (event.payload as { reason?: unknown }).reason;
      reason = typeof said === 'string' ? said : undefined;
    }
  }
  return reason;
}
