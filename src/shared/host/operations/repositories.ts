import { command, id, none, object, query } from './spec';
import type { FolderPlan, SetUpGitRequest } from '../../folderPlan';
import type { SaveWorktreeSetupRequest } from '../../worktreeSetup';
import type {
  CreateProjectRequest, GetGitHubRepositoryRequest, DisconnectRepositoryRequest, ExistingWorktree, ReconnectRepositoryRequest, Repository, RepositoryImpact
} from '../../contracts';

/** This computer's repositories: the folders added by hand, and their worktrees. */
export const REPOSITORIES_OPERATIONS = {
  addRepository: command<string, Repository>({ parse: id('the folder path') }),
  /** What the first commit of a folder without a history would hold. It changes nothing there. */
  planFolder: query<{ path: string }, FolderPlan>({ parse: object('the request') }),
  /** Makes that commit, after the person saw the plan, and answers with the whole path of the folder. */
  setUpGit: command<SetUpGitRequest, string>({ parse: object('the request') }),
  /** Where a new project goes unless the person says otherwise: the folder to make it in, `~/` for the person's home. */
  readProjectPlace: query<void, string>({ parse: none }),
  /** Makes the folder of a new project, with a first commit, and adds it. */
  createProject: command<CreateProjectRequest, Repository>({ parse: object('the request') }),
  /** Gets a repository from GitHub into a folder where a new project goes, and adds it. */
  getGitHubRepository: command<GetGitHubRepositoryRequest, Repository>({ parse: object('the request') }),
  getRepositoryImpact: query<string, RepositoryImpact>({ parse: id('the id') }),
  disconnectRepository: command<DisconnectRepositoryRequest, Repository>({ parse: object('the request') }),
  reconnectRepository: command<ReconnectRepositoryRequest, Repository>({ parse: object('the request') }),
  refreshRepository: command<string, Repository>({ parse: id('the id') }),
  saveWorktreeSetup: command<SaveWorktreeSetupRequest, Repository>({ parse: object('the request') }),
  /** The files of its folder that a setup can copy, by name. */
  listSetupFiles: query<string, string[]>({ parse: id('the id') }),
  listExistingWorktrees: query<string, ExistingWorktree[]>({ parse: id('the id') }),
} as const;
