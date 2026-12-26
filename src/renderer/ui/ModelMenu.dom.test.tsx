import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings } from '../../shared/contracts';
import { CLAUDE_ID, claudeState, codexState, makeModel } from '../../testSupport/agentCatalog';
import { chatAgents } from '../../testSupport/chatTestKit';
import { ModelMenu, type ModelAgents } from './ModelMenu';
import { OpenConnectionsContext, type OpenConnections } from './useConnections';

beforeEach(() => window.localStorage.clear());

type Value = Pick<AgentExecutionSettings, 'model' | 'modelProvider' | 'reasoningEffort'> & { runtimeId: string };

function show(agents: ModelAgents = chatAgents(), more: Partial<Parameters<typeof ModelMenu>[0]> = {}, connect?: OpenConnections) {
  const onChange = vi.fn();
  const onEffort = vi.fn();
  const outer = vi.fn();
  function Menu() {
    const [value, setValue] = useState<Value>({ runtimeId: 'codex', model: 'gpt-5.5', reasoningEffort: 'high' });
    return (
      <OpenConnectionsContext.Provider value={connect}>
        <div onKeyDown={outer}>
          <ModelMenu agents={agents} value={value} onChange={(choice, model, effort) => { onChange(choice, effort); setValue({ ...choice, ...(effort ? { reasoningEffort: effort } : {}) }); }}
            onEffort={(reasoningEffort) => { onEffort(reasoningEffort); setValue({ ...value, reasoningEffort }); }} {...more} />
        </div>
      </OpenConnectionsContext.Provider>
    );
  }
  render(<Menu />);
  return { onChange, onEffort, outer };
}
const trigger = () => screen.getByRole('button', { name: /^Model: / });
const options = () => screen.getAllByRole('option').map((option) => option.getAttribute('aria-label') ?? option.textContent);
const highlighted = () => document.querySelector('[role="option"][data-active="true"]')?.textContent;

it('is worked from the keyboard: it opens on the model in use, Enter chooses, and the focus goes back', async () => {
  const { onChange } = show();
  expect(trigger().getAttribute('aria-label')).toBe('Model: GPT-5.5 in Codex, effort High');
  await act(async () => { fireEvent.click(trigger()); });
  const list = screen.getByRole('listbox', { name: 'Model' });
  expect(document.activeElement).toBe(list);
  expect(highlighted()).toBe('GPT-5.5');
  fireEvent.keyDown(list, { key: 'ArrowDown' });
  await act(async () => { fireEvent.keyDown(list, { key: 'Enter' }); });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runtimeId: CLAUDE_ID, model: 'opus' }), undefined);
  expect(document.activeElement).toBe(trigger());
  expect(trigger().getAttribute('aria-label')).toBe('Model: Opus in Claude');
});

it('closes on Escape alone, not with what stands around it', async () => {
  const { onChange, outer } = show();
  await act(async () => { fireEvent.click(trigger()); });
  await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
  expect(trigger().getAttribute('aria-expanded')).toBe('false');
  expect([onChange.mock.calls, outer.mock.calls]).toEqual([[], []]);
});

it('changes the effort of the model in use in the row under the models, with the keys alone', async () => {
  const { onEffort } = show();
  await act(async () => { fireEvent.click(trigger()); });
  const key = (name: string) => act(async () => { fireEvent.keyDown(document.activeElement!, { key: name }); });
  // The row says the effort of now, and stands after the last model.
  expect(screen.getByRole('option', { name: 'Effort: High' })).toBeTruthy();
  await key('End');
  await key('ArrowRight');
  const efforts = within(screen.getByRole('listbox', { name: 'Effort' }));
  expect(efforts.getByRole('option', { name: 'High' }).getAttribute('aria-selected')).toBe('true');
  // Back to the models without a change, and in again.
  await key('ArrowLeft');
  expect(screen.queryByRole('listbox', { name: 'Effort' })).toBeNull();
  await key('ArrowRight');
  await key('ArrowUp');
  await key('Enter');
  expect(onEffort).toHaveBeenCalledExactlyOnceWith('low');
  expect(trigger().getAttribute('aria-expanded')).toBe('false');
});

it('opens on the chosen model and marks it, also while its agent has not named its models', async () => {
  const { runtimes, models } = chatAgents();
  render(<ModelMenu agents={{ runtimes, models: models.filter((model) => model.runtimeId === 'codex'), names: { [`${CLAUDE_ID}/haiku`]: 'Haiku 5.5' } }} value={{ runtimeId: CLAUDE_ID, model: 'haiku' }} onChange={() => undefined} />);
  expect(screen.getByRole('button').textContent).toBe('Haiku 5.5');
  await act(async () => { fireEvent.click(screen.getByRole('button')); });
  const chosen = screen.getByRole('option', { name: 'Haiku 5.5 in Claude' });
  expect([chosen.getAttribute('aria-selected'), chosen.getAttribute('data-active')]).toEqual(['true', 'true']);
});

it('reads the models of the chosen agent as it opens, where that agent names them only when asked', async () => {
  const discover = vi.fn(async () => undefined);
  const asked = (state: ReturnType<typeof codexState>) => {
    state.preflight.capabilities = { ...state.preflight.capabilities, modelCatalog: { ...state.preflight.capabilities.modelCatalog, activation: 'EXPLICIT' } };
    return state;
  };
  show({ runtimes: [asked(codexState()), asked(claudeState())], models: [makeModel('codex', 'gpt-5.5', { isDefault: true })], discover });
  await act(async () => { fireEvent.click(trigger()); });
  // Every other agent's program starts only for the person who asks for its models.
  expect(discover).toHaveBeenCalledExactlyOnceWith('codex');
  await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Claude' })).getByRole('option', { name: 'Show its models' })); });
  expect(discover).toHaveBeenLastCalledWith(CLAUDE_ID);
});

it('keeps its place in the list where the models that were asked for come', async () => {
  const claude = claudeState();
  claude.preflight.capabilities = { ...claude.preflight.capabilities, modelCatalog: { ...claude.preflight.capabilities.modelCatalog, activation: 'EXPLICIT' } };
  const Menu = () => {
    const [models, setModels] = useState([makeModel('codex', 'gpt-5.5', { isDefault: true })]);
    const discover = async () => setModels((now) => [...now, makeModel(CLAUDE_ID, 'opus', { isDefault: true }), makeModel(CLAUDE_ID, 'haiku')]);
    return <ModelMenu agents={{ runtimes: [codexState(), claude], models, discover }} value={{ runtimeId: 'codex', model: 'gpt-5.5' }} onChange={() => undefined} />;
  };
  render(<Menu />);
  await act(async () => { fireEvent.click(screen.getByRole('button')); });
  const inClaude = () => within(screen.getByRole('group', { name: 'Claude' }));
  const step = inClaude().getByRole('option', { name: 'Show its models' });
  fireEvent.pointerMove(step);
  await act(async () => { fireEvent.click(step); });
  expect(inClaude().queryByRole('option', { name: 'Show its models' })).toBeNull();
  expect(inClaude().getAllByRole('option').some((row) => row.dataset.active === 'true')).toBe(true);
});

it('says that an agent\'s models could not be read, and reads them again when asked', async () => {
  const discover = vi.fn(async () => { throw new Error('offline'); });
  const codex = codexState();
  codex.preflight.capabilities = { ...codex.preflight.capabilities, modelCatalog: { ...codex.preflight.capabilities.modelCatalog, activation: 'EXPLICIT' } };
  const onReading = vi.fn();
  show({ runtimes: [codex], models: [], discover }, { onReading });
  await act(async () => { fireEvent.click(trigger()); });
  expect(onReading.mock.calls).toEqual([['loading'], ['failed']]);
  expect(screen.getByText('Its models could not be read')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Read its models again' })); });
  expect(discover).toHaveBeenCalledTimes(2);
});

it('shows each agent\'s first models in its own order, with the chosen one and those used last, and finds the others', async () => {
  const many = Array.from({ length: 14 }, (_, index) => makeModel('codex', `model-${index}`));
  show({ ...chatAgents(), models: many });
  await act(async () => { fireEvent.click(trigger()); });
  // The one in use is there too, though its agent does not name it any more.
  expect(options()).toEqual(['GPT 5.5 in Codex', 'model-0 in Codex', 'model-1 in Codex', 'model-2 in Codex', 'More models', 'Its own default']);
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Find a model' }), { target: { value: 'model-9' } }); });
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'model-9 in Codex' })); });
  await act(async () => { fireEvent.click(trigger()); });
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'model-0 in Codex' })); });
  await act(async () => { fireEvent.click(trigger()); });
  expect(options()).toEqual(['model-0 in Codex', 'model-1 in Codex', 'model-2 in Codex', 'model-9 in Codex', 'More models', 'Its own default']);
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'More models' })); });
  expect(options()).toHaveLength(15);
});

it('keeps an effort that the person chose for a model that offers it, and leaves an unchosen one to the new model', async () => {
  const efforts = { supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low' };
  const { onChange } = show({ ...chatAgents(), models: [makeModel('codex', 'gpt-5.5', efforts), makeModel('codex', 'next', efforts), makeModel('codex', 'plain')] });
  const pick = async (name: string) => {
    await act(async () => { fireEvent.click(trigger()); });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name })); });
  };
  await pick('next in Codex');
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'next' }), 'high');
  await pick('plain in Codex');
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'plain' }), undefined);
});

it('leaves out the agent in the name of its default alone, which stands under the agent', async () => {
  show({ ...chatAgents(), models: [makeModel('codex', 'gpt-5.5'), makeModel(CLAUDE_ID, 'default', { displayName: 'Claude default' }), makeModel(CLAUDE_ID, 'opus', { displayName: 'Claude Opus' })] });
  await act(async () => { fireEvent.click(trigger()); });
  expect(within(screen.getByRole('group', { name: 'Claude' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Default', 'Claude Opus']);
});

it('names why a model cannot do the work, and does not take it', async () => {
  const { onChange } = show(chatAgents(), { limits: { model: (model) => (model.model === 'opus' ? 'Reads no images' : undefined) } });
  await act(async () => { fireEvent.click(trigger()); });
  const opus = screen.getByRole('option', { name: 'Opus in Claude' });
  expect([opus.getAttribute('aria-disabled'), opus.textContent]).toEqual(['true', 'OpusReads no images']);
  fireEvent.click(opus);
  expect(onChange).not.toHaveBeenCalled();
});

it('gathers the agents that need an account in one last row, which connects them', async () => {
  const connect = vi.fn();
  const place = { kind: 'THIS_COMPUTER' } as const;
  const connection = { id: `system:${CLAUDE_ID}`, kind: 'system', runtimeId: CLAUDE_ID, place, state: 'expired', runningTurns: 0, forgettable: false } as const;
  show({ ...chatAgents(), connections: [connection] }, {}, connect);
  await act(async () => { fireEvent.click(trigger()); });
  expect(screen.queryByRole('group', { name: 'Claude' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Connect Claude' })); });
  expect(connect).toHaveBeenCalledExactlyOnceWith(CLAUDE_ID);
});

it('keeps the name and the effort of a choice whose agent has not named its models since the start', () => {
  const agents = chatAgents();
  show({ ...agents, models: agents.models.filter((model) => model.runtimeId !== 'codex'), names: { 'codex/gpt-5.5': 'GPT-5.5' } });
  expect(trigger().getAttribute('aria-label')).toBe('Model: GPT-5.5 in Codex, effort High');
});
