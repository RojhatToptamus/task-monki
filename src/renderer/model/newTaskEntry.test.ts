import { describe, expect, it } from 'vitest';
import { newTaskEntry } from './newTaskEntry';

describe('opening New task', () => {
  it('offers Runner alone only once the board has loaded with nothing to create in on This computer', () => {
    // While the board loads, This computer may yet have a repository: nothing opens on Runner alone.
    expect(newTaskEntry({ loading: true, localCanCreate: false, teamCanCreate: true })).toBe('closed');
    expect(newTaskEntry({ loading: false, localCanCreate: false, teamCanCreate: true })).toBe('runner-alone');
    expect(newTaskEntry({ loading: false, localCanCreate: true, teamCanCreate: true })).toBe('both');
    expect(newTaskEntry({ loading: false, localCanCreate: true, teamCanCreate: false })).toBe('local');
    // Signed in to a team with no runner the person may create on, and nothing here to create in.
    expect(newTaskEntry({ loading: false, localCanCreate: false, teamCanCreate: false })).toBe('closed');
  });
});
