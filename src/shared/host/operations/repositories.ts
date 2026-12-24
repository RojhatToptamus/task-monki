import { command, id, object, query } from './spec';
import type {
  DisconnectRepositoryRequest, ExistingWorktree, ReconnectRepositoryRequest, Repository, RepositoryImpact
} from '../../contracts';

/** This computer's repositories: the folders added by hand, and their worktrees. */
export const REPOSITORIES_OPERATIONS = {
  addRepository: command<string, Repository>({ parse: id('the folder path') }),
  getRepositoryImpact: query<string, RepositoryImpact>({ parse: id('the id') }),
  disconnectRepository: command<DisconnectRepositoryRequest, Repository>({ parse: object('the request') }),
  reconnectRepository: command<ReconnectRepositoryRequest, Repository>({ parse: object('the request') }),
  refreshRepository: command<string, Repository>({ parse: id('the id') }),
  listExistingWorktrees: query<string, ExistingWorktree[]>({ parse: id('the id') }),
} as const;
