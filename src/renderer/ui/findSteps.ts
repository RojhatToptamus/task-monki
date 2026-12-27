import type { ChoiceGroup } from '../parts/choiceList';

/** A step that Find offers beside what it finds. */
export interface FindStep {
  id: string;
  label: string;
  /** The keys that do the same. */
  keys?: string;
  /** Why it waits. */
  held?: string;
  /** The person stays where they are, and so does the focus. */
  stays?: true;
  /** Other words that a person types for it. */
  finds?: string;
  run(): void;
}

export interface FindStepGroup {
  key: string;
  /** Names what its steps have in common. The first ones say it themselves. */
  label?: string;
  steps: readonly FindStep[];
}

export const STEP_VALUE = 'STEP:';

const wordsOf = (text: string) => text.toLocaleLowerCase().split(/\s+/u).filter(Boolean);

/** The steps as the list shows them: all of them without words, else those in whose name, group or other words each typed word begins one. */
export function stepChoices(groups: readonly FindStepGroup[], query: string): ChoiceGroup[] {
  const wanted = wordsOf(query);
  return groups.flatMap(({ key, label, steps }) => {
    const choices = steps.filter((step) => {
      const has = wordsOf(`${step.label} ${label ?? ''} ${step.finds ?? ''}`);
      return wanted.every((word) => has.some((own) => own.startsWith(word)));
    }).map((step) => ({
      value: `${STEP_VALUE}${step.id}`, label: step.label, ...(step.keys ? { note: step.keys } : {}),
      ...(step.held ? { blocked: step.held } : {})
    }));
    return choices.length ? [{ key, ...(label ? { label } : {}), choices }] : [];
    // A line parts them from what was found.
  }).map((group, index) => (index === 0 ? { ...group, apart: true as const } : group));
}

/** How many of one kind show before the steps; the others stand behind one row. */
const FIRST = 6;
/** A row that would hide no more than this says nothing. */
const FEW = 2;

/** Things of one kind that were found, the first ones in view. */
export function foundGroup(key: string, label: string, choices: ChoiceGroup['choices']): ChoiceGroup | undefined {
  if (!choices.length) return undefined;
  if (choices.length <= FIRST + FEW) return { key, label, choices };
  return { key, label, choices: choices.slice(0, FIRST), more: { label: `${choices.length - FIRST} more`, choices: choices.slice(FIRST) } };
}
