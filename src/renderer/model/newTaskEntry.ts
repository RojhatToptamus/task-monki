/**
 * Whether the app's New task opens now, and with which locations. This computer needs its board
 * loaded with a repository to create in; Runner needs a runner of the team's the person may create
 * on. Runner alone is offered only once the board has loaded, when This computer is known to have
 * nothing to create in, or where there is no This computer.
 */
export function newTaskEntry(input: { loading: boolean; localCanCreate: boolean; teamCanCreate: boolean }): 'closed' | 'both' | 'local' | 'runner-alone' {
  if (input.loading) return 'closed';
  if (input.localCanCreate) return input.teamCanCreate ? 'both' : 'local';
  return input.teamCanCreate ? 'runner-alone' : 'closed';
}
