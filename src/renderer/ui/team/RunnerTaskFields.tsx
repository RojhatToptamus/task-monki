import type { ReactNode } from 'react';
import { repositoryDisplayPath } from '../../model/repositories';
import { oneTeamRows, placeKey, rowNotes, type RepositoryRow, type TaskPlace } from '../../model/repositoryRows';
import { runnerAwayWords } from '../../model/team';
import { Field, FieldError } from '../../parts/Field';
import { Select } from '../../parts/Select';

/** One placeholder for the description a task's agent reads, wherever it is written. */
export const TASK_DESCRIPTION_PLACEHOLDER = 'What the agent should do';

export interface TaskRepositoryFieldProps {
  /** The repositories the person may create a task in: This computer's and their teams'. */
  rows: readonly RepositoryRow[];
  /** Each of the person's teams by id. */
  teams?: ReadonlyMap<string, string>;
  rowKey: string | undefined;
  onRowChange(rowKey: string): void;
  /** Makes a project on This computer; absent where the task cannot go there. */
  onNewProject?: (() => void) | undefined;
  /** The team that will see the task, where it runs on one of the team's runners. */
  sharedWith?: ReactNode;
  /** What new work in it starts from, at the end of its name. */
  base?: ReactNode;
  /** What became of that base. */
  baseProblem?: string | undefined;
  disabled: boolean;
}

/**
 * The repository a task goes to: one list, This computer's rows and the teams' merged by
 * `github:<id>`, each named by its owner on GitHub or its folder, and whose it is: its team, where
 * the rows are not all one team's, or Local only; and Read only where GitHub lets the
 * person not push. Under the list, the team that will see the task, when it runs on a runner.
 */
export function TaskRepositoryField({ rows, teams, rowKey, onRowChange, onNewProject, sharedWith, base, baseProblem, disabled }: TaskRepositoryFieldProps) {
  const oneTeam = oneTeamRows(rows);
  // While the lists load the field is empty and says nothing: the form's reason says why it waits.
  return (
    <Field label="Repository" end={base} {...(sharedWith ? { help: <>Shared with {sharedWith}</> } : {})}>
      <Select label="Repository" value={rowKey ?? ''} fills showsNote finds disabled={disabled || rows.length === 0} onChange={onRowChange}
        {...(onNewProject ? { step: { label: 'New project…', onPress: onNewProject } } : {})}
        placeholder={rows.length ? 'Select a repository' : ''}
        options={rows.map((row) => {
          const folder = row.local?.repository.path;
          const notes = rowNotes(row, { ...(teams ? { teams } : {}), oneTeam });
          return {
            value: row.key, label: row.name, note: notes.length ? notes.join(', ') : folder ? repositoryDisplayPath(folder) : row.owner ?? '',
            finds: folder ?? `${row.owner}/${row.name}`
          };
        })} />
      <FieldError>{baseProblem}</FieldError>
    </Field>
  );
}

/**
 * Where a task runs: This computer or one of the repository's team's runners, each with
 * where it stands. Shown only where there is a choice; one place, or none, is said by the form's
 * reason when it cannot take the task. A place no longer offered stays chosen, and holds Create.
 */
export function TaskPlaceField({ places, placeKey: chosen, held, onPlaceChange, disabled }: {
  places: readonly TaskPlace[];
  placeKey: string | undefined;
  /** It stands whatever the choice, because the form opened before the choice was known. */
  held: boolean;
  onPlaceChange(placeKey: string): void;
  disabled: boolean;
}) {
  if (places.length < 2 && !held) return null;
  return <Field label="Runs on">
    <Select label="Runs on" fills value={chosen ?? ''} disabled={disabled} onChange={onPlaceChange} placeholder="Choose a runner"
      options={places.map((place) => ({
        value: placeKey(place),
        label: place.kind === 'THIS_COMPUTER' ? 'This computer' : runnerAwayWords({ ...place.runner, lastSeenAt: place.runner.lastSeenAt ?? null }) ?? place.runner.name
      }))} />
  </Field>;
}
