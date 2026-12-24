/**
 * Whether New task opens at its writing size. The size is the person's
 * arrangement, so it is kept in local storage and restored when the modal
 * opens again (DESIGN.md 11.2); losing it only opens the modal at its usual size.
 */
const EXPANDED_KEY = 'task-monki.new-task-expanded.v1';

export function readNewTaskExpanded(): boolean {
  try {
    return window.localStorage.getItem(EXPANDED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeNewTaskExpanded(expanded: boolean): void {
  try {
    if (expanded) window.localStorage.setItem(EXPANDED_KEY, 'true');
    else window.localStorage.removeItem(EXPANDED_KEY);
  } catch {
    // Storage can be unavailable; the size is a convenience.
  }
}

/**
 * Where a task in each repository last ran: This computer or a runner, by the repository's
 * row key. The person's convenience, so kept in local storage like the size; losing it opens New
 * task on the repository's default place. At most `PLACES_KEPT` repositories, the latest kept.
 */
const PLACES_KEY = 'task-monki.new-task-places.v1';
const PLACES_KEPT = 100;

export function readTaskPlace(rowKey: string): string | undefined {
  const place = readPlaces()[rowKey];
  return typeof place === 'string' ? place : undefined;
}

export function writeTaskPlace(rowKey: string, place: string): void {
  try {
    const { [rowKey]: _previous, ...others } = readPlaces();
    const kept = Object.entries(others).slice(-(PLACES_KEPT - 1));
    window.localStorage.setItem(PLACES_KEY, JSON.stringify(Object.fromEntries([...kept, [rowKey, place]])));
  } catch {
    // Storage can be unavailable; the place is a convenience.
  }
}

function readPlaces(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(PLACES_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
