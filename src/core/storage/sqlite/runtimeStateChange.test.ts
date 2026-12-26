import { describe, expect, it } from 'vitest';
import type { AgentRuntimeStoreState } from '../../../shared/agentRuntime';
import { changedNothing, draftOf, frozen, RUNTIME_COLLECTIONS, runtimeStateChange } from './runtimeStateChange';

/** A state whose lists hold only `items`, of any shape. */
const stateOf = (items: object[]) => ({
  ...Object.fromEntries(RUNTIME_COLLECTIONS.map((key) => [key, []])), items
}) as unknown as AgentRuntimeStoreState;
const item = (id: string, text = '') => frozen({ id, payload: { text } });
/** A stored record that nobody may look into: a write that reads it does work for all of the history. */
const untouchable = (id: string) => new Proxy({ id }, { get: () => { throw new Error(`Looked into ${id}.`); } });

describe('what a write changed', () => {
  it('is found without a look into any record that the write left alone', () => {
    const previous = stateOf([untouchable('a'), item('b', 'old'), untouchable('c')]);
    const next = draftOf(previous);
    (next.items as object[])[1] = { id: 'b', payload: { text: 'new' } };
    expect(runtimeStateChange(previous, next).items).toEqual({ written: [{ record: item('b', 'new'), before: item('b', 'old') }], removed: [] });
  });

  it('names new, replaced and removed records, in the middle and at both ends', () => {
    const previous = stateOf([item('a'), item('b'), item('c'), item('d')]);
    const next = { ...draftOf(previous), items: [item('new'), previous.items[1], item('c', 'changed'), item('last')] } as unknown as AgentRuntimeStoreState;
    const { written, removed } = runtimeStateChange(previous, next).items;
    expect(written.map(({ record, before }) => [record.id, before?.id])).toEqual([['new', undefined], ['c', 'c'], ['last', undefined]]);
    expect(removed.map(({ id }) => id).sort()).toEqual(['a', 'd']);
  });

  it('is nothing where a record was replaced by one that says the same', () => {
    const previous = stateOf([item('a', 'same')]);
    const next = draftOf(previous);
    (next.items as object[])[0] = { id: 'a', payload: { text: 'same', missing: undefined } };
    expect(changedNothing(runtimeStateChange(previous, next))).toBe(true);
    expect(next.items[0]).toBe(previous.items[0]);
  });

  it('is stored as its own copy, which neither the writer nor a reader can change', () => {
    const previous = stateOf([]);
    const next = draftOf(previous);
    const written = { id: 'a', payload: { text: 'as written' } };
    (next.items as object[]).push(written);
    runtimeStateChange(previous, next);
    written.payload.text = 'changed later';
    const stored = next.items[0] as unknown as typeof written;
    expect(stored.payload.text).toBe('as written');
    expect(() => { stored.payload.text = 'changed by a reader'; }).toThrow(TypeError);
  });
});
