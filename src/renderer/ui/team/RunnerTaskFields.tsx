import type { ReactNode } from 'react';
import { repositoryDisplayPath, type RepositoryOption } from '../../model/repositories';
import { oneTeamRows, placeKey, rowNotes, type RepositoryRow, type TaskPlace } from '../../model/repositoryRows';
import { runnerAwayWords } from '../../model/team';
import { RepositorySelect } from '../RepositoryPicker';

/** One placeholder for the description a task's agent reads, wherever it is written. */
export const TASK_DESCRIPTION_PLACEHOLDER = 'What the agent should do';

export interface TaskRepositoryFieldProps {
  /** Prefixes the fields' ids, so two forms never share one. */
  idPrefix: string;
  /** The repositories the person may create a task in: This computer's and their teams'. */
  rows: readonly RepositoryRow[];
  /** Each of the person's teams by id. */
  teams?: ReadonlyMap<string, string>;
  rowKey: string | undefined;
  onRowChange(rowKey: string): void;
  /** The team that will see the task, where it runs on one of the team's runners. */
  sharedWith?: ReactNode;
  disabled: boolean;
}

/**
 * The repository a task goes to: one list, This computer's rows and the teams' merged by
 * `github:<id>`, each named by its owner on GitHub or its folder, and whose it is: its team, where
 * the rows are not all one team's, or Local only; and Read only where GitHub lets the
 * person not push. Under the list, the team that will see the task, when it runs on a runner.
 */
export function TaskRepositoryField({ idPrefix, rows, teams, rowKey, onRowChange, sharedWith, disabled }: TaskRepositoryFieldProps) {
  const options: RepositoryOption[] = rows.map((row) => {
    const folder = row.local?.repository.path;
    return folder
      ? { id: row.key, name: row.name, path: folder, displayPath: repositoryDisplayPath(folder), taskCount: 0, status: 'AVAILABLE', detail: 'path' }
      : { id: row.key, name: row.name, path: `${row.owner}/${row.name}`, displayPath: row.owner ?? '', taskCount: 0, status: 'AVAILABLE', detail: 'name' };
  });
  const oneTeam = oneTeamRows(rows);
  const notes = (key: string) => {
    const row = rows.find((candidate) => candidate.key === key);
    return row ? rowNotes(row, { ...(teams ? { teams } : {}), oneTeam }) : [];
  };
  return <fieldset className="field tm-newtask-repository">
    <legend>Repository</legend>
    {/* While the lists load the field is empty and says nothing: the form's reason says why it waits. */}
    <RepositorySelect options={options} selectedId={rowKey ?? ''} disabled={disabled} ariaLabel="Repository"
      emptyLabel="" optionNotes={notes} describedBy={sharedWith ? `${idPrefix}-team` : undefined} onChange={onRowChange} />
    {sharedWith ? <small id={`${idPrefix}-team`}>Shared with {sharedWith}</small> : null}
  </fieldset>;
}

/**
 * Where a task runs: This computer or one of the repository's team's runners, each with
 * where it stands. Shown only where there is a choice; one place, or none, is said by the form's
 * reason when it cannot take the task. A place no longer offered stays chosen, and holds Create.
 */
export function TaskPlaceField({ idPrefix, places, placeKey: chosen, held, onPlaceChange, disabled }: {
  idPrefix: string;
  places: readonly TaskPlace[];
  placeKey: string | undefined;
  /** It stands whatever the choice, because the form opened before the choice was known. */
  held: boolean;
  onPlaceChange(placeKey: string): void;
  disabled: boolean;
}) {
  if (places.length < 2 && !held) return null;
  return <div className="field">
    <label className="field__label" htmlFor={`${idPrefix}-place`}>Runs on</label>
    <select id={`${idPrefix}-place`} value={chosen ?? ''} disabled={disabled} onChange={(event) => onPlaceChange(event.target.value)}>
      {places.some((place) => placeKey(place) === chosen) ? null : <option value="" disabled>{places.length ? 'Choose a runner' : ''}</option>}
      {places.map((place) => <option key={placeKey(place)} value={placeKey(place)}>
        {place.kind === 'THIS_COMPUTER' ? 'This computer'
          : runnerAwayWords({ ...place.runner, lastSeenAt: place.runner.lastSeenAt ?? null }) ?? place.runner.name}
      </option>)}
    </select>
  </div>;
}
