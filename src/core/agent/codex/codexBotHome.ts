import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UserFacingError } from '../../../shared/userFacingError';
import { execFileOwnedPortable } from '../../process/ownedProcess';
import { sanitizeEnvironment } from '../../process/ProcessSupervisor';
import { CODEX_ENVIRONMENT_POLICY } from './CodexEnvironmentPolicy';

/** The file in which Codex keeps a sign-in, unless the person had it use the system's keychain. */
const SIGN_IN = 'auth.json';
const MODELS_TIMEOUT_MS = 20_000;

/** Codex's own home where its environment names none. */
export function codexHomeOf(environment: NodeJS.ProcessEnv): string {
  return environment.CODEX_HOME || path.join(environment.HOME || environment.USERPROFILE || os.homedir(), '.codex');
}

/** Whether a home of the bots can use the sign-in that this one holds. */
export function signInIsFile(home: string): Promise<boolean> {
  return fs.stat(path.join(home, SIGN_IN)).then((file) => file.isFile(), () => false);
}

/**
 * The home in which Codex speaks for the bots on one connection, so that it reads no rules, skills or settings of the
 * person. It holds a link to the connection's sign-in and no copy: a copy would go stale as Codex renews it. Answers
 * with the values that each start of Codex takes besides.
 */
export async function prepareCodexBotHome(input: {
  home: string;
  /** The connection's own home; none for a key, which Codex gets in memory at each start. */
  signInFrom?: string;
  executable: string;
  environment: NodeJS.ProcessEnv;
}): Promise<string[]> {
  const { home, signInFrom, executable } = input;
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const link = path.join(home, SIGN_IN);
  await fs.rm(link, { force: true });
  if (signInFrom !== undefined) {
    if (!await signInIsFile(signInFrom)) throw new UserFacingError(SIGN_IN_ELSEWHERE);
    const signIn = path.join(signInFrom, SIGN_IN);
    await fs.symlink(signIn, link).catch((error: unknown) => {
      // Windows lets only some accounts make one. Codex writes the file in its place, so a second name of it serves too.
      if (process.platform !== 'win32') throw error;
      return fs.link(signIn, link);
    });
  }
  const models = path.join(home, 'models.json');
  const { stdout } = await execFileOwnedPortable(executable, ['debug', 'models'], {
    cwd: home, env: { ...sanitizeEnvironment(input.environment, CODEX_ENVIRONMENT_POLICY.allowedKeys), CODEX_HOME: home },
    timeout: MODELS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024
  });
  await fs.writeFile(models, bareModels(stdout), { mode: 0o600 });
  return [`model_catalog_json=${JSON.stringify(models)}`];
}

export const SIGN_IN_ELSEWHERE = 'Codex keeps this sign-in outside of its folder, so it cannot speak for a bot. Choose another agent.';

/**
 * Codex's own list of models, each without what Codex gives to it by its name. Otherwise the app's tools become
 * functions inside a script, and a picture that one returns goes to the model as text.
 */
function bareModels(list: string): string {
  const { models } = JSON.parse(list) as { models: Array<Record<string, unknown>> };
  return JSON.stringify({
    models: models.map((model) => ({
      ...model, tool_mode: 'direct', apply_patch_tool_type: null, experimental_supported_tools: [], multi_agent_version: 'disabled'
    }))
  });
}
