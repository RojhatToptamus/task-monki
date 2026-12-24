import { useCallback, useEffect, useState } from 'react';
import type { HubClient } from '../../api/hubClient';
import type { GitHostRepositoryId } from '../../../shared/gitHostRepository';
import type { RepositorySetup, RepositorySetupRecord } from '../../../shared/repositorySetup';

export interface RepositorySetupState {
  /** What the team saved, once read; an empty script and no variables before anyone saved any. */
  setup?: RepositorySetupRecord;
  /** Why it could not be read. */
  error?: string;
  /** Reads it again. */
  reload(): void;
  /** Saves it in place of what was there (owners and admins), and keeps what the hub answered. */
  save(setup: RepositorySetup): Promise<void>;
  /** Sets one secret in place of its value (owners and admins); the hub answers its names alone. */
  setSecret(secret: { name: string; value: string }): Promise<void>;
  removeSecret(name: string): Promise<void>;
}

/**
 * One of a team's repositories' setup, read from the hub as the surface opens and when it
 * asks again. Nothing polls: a change someone else saves shows the next time it opens.
 */
export function useRepositorySetup(client: HubClient, organizationId: string, repositoryId: GitHostRepositoryId): RepositorySetupState {
  const key = `${organizationId}\n${repositoryId}`;
  const [read, setRead] = useState<{ key: string; setup?: RepositorySetupRecord; error?: string }>();
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let current = true;
    void client.repositorySetup(organizationId, repositoryId).then(
      (setup) => { if (current) setRead({ key, setup }); },
      (caught: unknown) => { if (current) setRead({ key, error: caught instanceof Error ? caught.message : 'The setup could not be read.' }); }
    );
    return () => { current = false; };
  }, [client, organizationId, repositoryId, key, asked]);
  const reload = useCallback(() => setAsked((count) => count + 1), []);
  const save = useCallback(async (setup: RepositorySetup) => {
    const saved = await client.saveRepositorySetup(organizationId, repositoryId, setup);
    setRead({ key, setup: saved });
  }, [client, organizationId, repositoryId, key]);
  // A secret applies as it is set, apart from the script and variables a form saves: only the secrets' names change here.
  const keepSecrets = useCallback((answered: RepositorySetupRecord) => {
    setRead((current) => (current?.key === key && current.setup ? { key, setup: { ...current.setup, secrets: answered.secrets } } : { key, setup: answered }));
  }, [key]);
  const setSecret = useCallback(async (secret: { name: string; value: string }) => {
    keepSecrets(await client.setRepositorySecret(organizationId, repositoryId, secret));
  }, [client, organizationId, repositoryId, keepSecrets]);
  const removeSecret = useCallback(async (name: string) => {
    keepSecrets(await client.removeRepositorySecret(organizationId, repositoryId, name));
  }, [client, organizationId, repositoryId, keepSecrets]);
  const shown = read?.key === key ? read : undefined;
  return { ...(shown?.setup ? { setup: shown.setup } : {}), ...(shown?.error ? { error: shown.error } : {}), reload, save, setSecret, removeSecret };
}
