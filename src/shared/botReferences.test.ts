import { describe, expect, it } from 'vitest';
import type { BotRef, ShortRef } from './bot';
import { botReferences, factsAt, findTarget, plainReferences, type AnswerFacts, type NamedThing } from './botReferences';

const refs: ShortRef[] = [
  { kind: 't', number: 4, targetId: 'task-a', givenAt: '2026-07-19T12:00:00.000Z' }, { kind: 't', number: 5, targetId: 'task-gone', givenAt: '2026-07-19T12:00:00.000Z' }, { kind: 't', number: 6, targetId: 'task-elsewhere', givenAt: '2026-07-19T12:00:00.000Z' },
  { kind: 'p', number: 1, targetId: 'project-a', givenAt: '2026-07-19T12:00:00.000Z' }, { kind: 'q', number: 3, targetId: 'question-a', givenAt: '2026-07-19T12:00:00.000Z' }
];
const things: Record<string, NamedThing> = { 'task-a': { title: 'Address form' }, 'task-gone': { title: 'Old export', gone: true }, 'project-a': { title: 'store_front' }, 'project-a/41': { title: 'Export orders' } };
const facts: AnswerFacts = {
  refs, openTasks: [{ id: 'task-a', title: 'Address form' }, { id: 'task-x', title: 'Twice' }, { id: 'task-y', title: 'Twice' }],
  find: (ref: BotRef) => things[ref.kind === 'PULL_REQUEST' ? `${ref.repositoryId}/${ref.number}` : ref.id]
};
const TASK = { kind: 'TASK', id: 'task-a' };

describe('botReferences', () => {
  it('links the first naming of a thing by the title that it has now', () => {
    expect(botReferences('Sent [[task:t4]] back. [[task:t4]] in [[project:p1]] is [[pull:p1/41]].', facts)).toEqual({
      text: 'Sent [Address form](#ref-0) back. Address form in [store\\_front](#ref-1) is [Export orders](#ref-2).',
      links: [TASK, { kind: 'PROJECT', id: 'project-a' }, { kind: 'PULL_REQUEST', repositoryId: 'project-a', number: 41 }], unknown: []
    });
  });

  it('keeps the title of a deleted task as plain words, and names nothing that the bot cannot know', () => {
    expect(botReferences('[[task:t5]] is done.', facts)).toEqual({ text: 'Old export is done.', links: [], unknown: [] });
    const invented = ['[[task:t9]]', '[[task:t6]]', '[[task:task-a]]', '[[task:p1]]', '[[task:q3]]', '[[pull:p1]]', '[[pull:p1/42]]', '[[project:t4]]'];
    for (const reference of invented) expect(botReferences(`See ${reference}.`, facts), reference).toMatchObject({ text: expect.stringMatching(/^See a (task|project|pull request) that isn't there\.$/u), links: [], unknown: [reference] });
  });

  // Catches an answer that seems to speak of a task which began only after it.
  it('makes no name of a number that was given only after the words', () => {
    const answer = 'See [[task:t4]].';
    expect(botReferences(answer, factsAt(facts, '2026-07-19T11:59:59.000Z'))).toEqual({ text: 'See a task that isn\'t there.', links: [], unknown: ['[[task:t4]]'] });
    expect(plainReferences(answer, factsAt(facts, '2026-07-19T11:59:59.000Z'))).toBe('See a task that isn\'t there.');
    for (const saidAt of ['2026-07-19T12:00:00.000Z', undefined]) expect(botReferences(answer, factsAt(facts, saidAt)).links).toEqual([TASK]);
  });

  it('takes a title in quotation marks for its task where exactly one open task has it', () => {
    expect(botReferences('I sent "Address form" back, and “Address form” waits.', facts)).toMatchObject({ text: 'I sent [Address form](#ref-0) back, and Address form waits.', links: [TASK] });
    for (const words of ['"address form"', '"Twice"', 'Address form', '"Address form "']) expect(botReferences(words, facts), words).toMatchObject({ text: words, links: [] });
  });

  it('makes no link of what the model typed itself, and leaves the web alone', () => {
    const typed = ['[Address form](task:t4)', '[Address form](#ref-0)', '![Address form](file:///etc/passwd)', '[Address form](javascript:alert)', '<a href="#ref-0">Address form</a>', '[Address form]( <#ref-0>)'];
    for (const link of typed) expect(botReferences(link, facts), link).toMatchObject({ text: 'Address form', links: [] });
    expect(botReferences('[Address form][1]\n\n[1]: #ref-0', facts).text).not.toContain('#ref-0');
    expect(botReferences('[the docs](https://example.com/a)', facts).text).toBe('[the docs](https://example.com/a)');
  });

  it('names a thing in a quote or in code without a link', () => {
    const quoted = botReferences('> [[task:t4]] and "Address form", [x](#ref-0)\n\n`[[task:t4]]`\n\n```\n[[project:p1]]\n```', facts);
    expect(quoted).toMatchObject({ text: '> Address form and "Address form", x\n\n`Address form`\n\n```\nstore_front\n```', links: [] });
  });

  it('lets no title become Markdown', () => {
    const hostile = { ...facts, find: () => ({ title: '](https://evil.example) **[[task:t4]]**\n# x' }) };
    expect(botReferences('[[task:t4]]', hostile).text).toBe('[\\]\\(https://evil.example\\) \\*\\*\\[\\[task:t4\\]\\]\\*\\* \\# x](#ref-0)');
  });

  it('shows no brackets while the answer comes in, and text that is no reference after 120 characters', () => {
    const answer = 'Sent [[task:t4]] back.';
    for (let length = 1; length <= answer.length; length += 1) expect(botReferences(answer.slice(0, length), facts, true).text.replace('[Address form](#ref-0)', ''), answer.slice(0, length)).not.toMatch(/[[\]]/u);
    const long = `A list [[${'x'.repeat(120)}`;
    expect(botReferences(long, facts, true).text).toBe(long);
    expect(botReferences('See [a] and [[t', facts, true).text).toBe('See [a] and ');
  });

  it('writes one kind of apostrophe outside of code, whichever agent speaks', () => {
    const titled = { ...facts, openTasks: [{ id: 'task-a', title: 'Don’t log out' }] };
    expect(botReferences('It’s done. "Don’t log out" isn\'t. `it’s`', titled).text).toBe('It\'s done. [Don’t log out](#ref-0) isn\'t. `it’s`');
    expect(plainReferences('It’s done.', facts)).toBe('It\'s done.');
  });

  it('gives plain words for a notice or a copy', () => {
    expect(plainReferences('[[task:t4]] and [[task:t9]] in [[project:p1]]', facts)).toBe('Address form and a task that isn\'t there in store_front');
  });
});

describe('findTarget', () => {
  const names = [{ kind: 't' as const, id: 'task-a', name: 'Address form' }, { kind: 't' as const, id: 'task-x', name: 'Twice' }, { kind: 't' as const, id: 'task-y', name: 'twice' }];

  it('takes a short id, a reference or an exact name', () => {
    for (const input of ['t4', ' [[task:t4]] ', 'address FORM']) expect(findTarget(input, refs, names), input).toEqual({ kind: 't', id: 'task-a' });
    expect(findTarget('[[project:p1]]', refs, [])).toEqual({ kind: 'p', id: 'project-a' });
  });

  it('answers with the names that exist where nothing or more than one thing is meant', () => {
    for (const input of ['t9', 'Address', 'Twice', 'task-a', '']) expect(findTarget(input, refs, names), input).toEqual({ names: ['Address form', 'Twice', 'twice'] });
  });
});
