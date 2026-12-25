import { DEFAULT_TASK_MANAGER_APP_SETTINGS, type TaskManagerThemePreference, type TaskManagerThemePreset } from './agent';
import { WORKFLOW_PHASES } from './collab/domain';
import { BOARD_COLORS, TASK_LOCATIONS, type Board, type CreateBoardRequest } from './contracts';
import { UserFacingError } from './userFacingError';

/** The longest view name, in characters. */
export const VIEW_NAME_CHARACTERS = 80;

/** The most repositories one view names, and the longest repository id it keeps. */
export const REPOSITORIES_PER_VIEW = 50;
export const REPOSITORY_ID_CHARACTERS = 100;

export interface PersonAppearance {
  theme: TaskManagerThemePreference;
  themePreset: TaskManagerThemePreset;
}

/** What the hub keeps for the person; `revision` rises with every change, so a client keeps the newest it read. */
export interface PersonPreferences {
  appearance: PersonAppearance;
  views: Board[];
  revision: number;
}

/** A view created or changed, with what the person keeps after it. */
export interface PersonViewAnswer extends PersonPreferences {
  view: Board;
}

/**
 * The appearance of a person who has not chosen one: each device's own light or dark, in the
 * app's theme.
 */
export const DEFAULT_PERSON_APPEARANCE: PersonAppearance = { theme: 'device', themePreset: DEFAULT_TASK_MANAGER_APP_SETTINGS.themePreset };

const COLORS = new Set<string>(BOARD_COLORS);
const PHASES = new Set<string>(WORKFLOW_PHASES);
const LOCATIONS = new Set<string>(TASK_LOCATIONS);

/**
 * A view's filter, checked as This computer's store checks one, with the same words. Its
 * repositories are This computer's ids, kept as they are: another computer applies those it knows.
 */
export function parseViewFilter(value: Record<string, unknown>): CreateBoardRequest {
  for (const key of Object.keys(value)) {
    if (!['name', 'color', 'repositoryIds', 'workflowPhases', 'locations'].includes(key)) throw new Error(`Unexpected field ${JSON.stringify(key)}.`);
  }
  const { name, color, repositoryIds, workflowPhases, locations } = value;
  if (typeof name !== 'string' || typeof color !== 'string' || !COLORS.has(color)
    || !strings(repositoryIds) || !strings(workflowPhases) || !strings(locations) || !locations.every((location) => LOCATIONS.has(location))) {
    throw new Error('Board filter is invalid.');
  }
  const trimmed = name.trim();
  if (!trimmed) throw new UserFacingError('Board name is required.');
  if (trimmed.length > VIEW_NAME_CHARACTERS || /\p{Cc}/u.test(trimmed)) throw new UserFacingError(`Board name must be at most ${VIEW_NAME_CHARACTERS} characters on one line.`);
  const repositories = [...new Set(repositoryIds)];
  if (repositories.length > REPOSITORIES_PER_VIEW) throw new UserFacingError(`A board names at most ${REPOSITORIES_PER_VIEW} repositories.`);
  if (repositories.some((id) => !id || id.length > REPOSITORY_ID_CHARACTERS || /[\p{Cc}\s]/u.test(id))) throw new Error('Board references an unknown repository.');
  const phases = [...new Set(workflowPhases)];
  if (phases.some((phase) => !PHASES.has(phase))) throw new Error('Board contains an invalid workflow phase.');
  // In the order the app names them, each once: a view holds a location or not.
  const held = TASK_LOCATIONS.filter((location) => locations.includes(location));
  // A view that names repositories holds only This computer's tasks, so it never holds Runner alone.
  if (repositories.length > 0 && held.length === 1 && held[0] === 'RUNNER') throw new Error('A board that names repositories holds no runner tasks.');
  return { name: trimmed, color: color as Board['color'], repositoryIds: repositories, workflowPhases: phases as Board['workflowPhases'], locations: held };
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string');
