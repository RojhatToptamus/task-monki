import { describe, expect, it } from 'vitest';
import { NO_PLACES, step, visit, type Place } from './placeHistory';

const seen = (...places: Place[]) => places.reduce(visit, NO_PLACES);
const all = () => true;
const board: Place = { view: 'board' };
const task = (taskId: string, tab?: string): Place => ({ view: 'board', task: { hostId: 'local', taskId }, ...(tab ? { tab } : {}) });

describe('the places that a person saw', () => {
  it('leads back and forward through pages, tasks, chats, Designs and pages of Settings', () => {
    const chat: Place = { view: 'chats', chat: { taskId: 'c1' } };
    const agents: Place = { view: 'settings', section: 'agents' };
    let history = seen(board, task('t1'), chat, agents);
    const back: Place[] = [];
    for (let at = step(history, -1, all); at; at = step(history, -1, all)) { history = at.history; back.push(at.place); }
    expect(back).toEqual([chat, task('t1'), board]);
    expect(step(history, 1, all)!.place).toEqual(task('t1'));
  });

  it('keeps the tab a task showed last, so a tab is no place of its own', () => {
    const history = seen(board, task('t1', 'overview'), task('t1', 'review'), { view: 'inbox' });
    expect(history.places).toHaveLength(3);
    expect(step(history, -1, all)!.place).toEqual(task('t1', 'review'));
  });

  it('skips what is no longer there, and does not stop at the place that shows', () => {
    const history = seen(board, task('gone'), board);
    expect(step(history, -1, (place) => place.task?.taskId !== 'gone')).toBeUndefined();
    expect(step(seen({ view: 'inbox' }, task('gone'), board), -1, (place) => place.task?.taskId !== 'gone')!.place).toEqual({ view: 'inbox' });
  });

  it('takes a new way from a place the person went back to', () => {
    const back = step(seen(board, task('t1'), task('t2')), -1, all)!.history;
    const history = visit(back, { view: 'inbox' });
    expect(history.places).toEqual([board, task('t1'), { view: 'inbox' }]);
    expect(step(history, 1, all)).toBeUndefined();
  });

  it('counts a Designs page once, before and after it says which Design it opens', () => {
    expect(seen(board, { view: 'designs' }, { view: 'designs', designId: 'd1' }).places).toHaveLength(2);
    expect(seen(board, { view: 'designs', designId: 'd1' }, { view: 'designs', designId: 'd2' }).places).toHaveLength(3);
  });

  it('stays short', () => {
    expect(seen(...Array.from({ length: 80 }, (_, index) => task(`t${index}`))).places).toHaveLength(50);
  });
});
