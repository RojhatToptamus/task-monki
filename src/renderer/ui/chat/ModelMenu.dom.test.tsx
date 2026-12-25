import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings } from '../../../shared/contracts';
import { CLAUDE_ID, claudeState, codexState, makeModel } from '../../../testSupport/agentCatalog';
import { chatAgents } from '../../../testSupport/chatTestKit';
import type { ChatAgents } from './chatHost';
import { ModelMenu } from './ModelMenu';

beforeEach(() => window.localStorage.clear());

function show(agents: ChatAgents = chatAgents()) {
  const onChange = vi.fn();
  const outer = vi.fn();
  function Menu() {
    const [open, setOpen] = useState(false);
    const [settings, setSettings] = useState<AgentExecutionSettings & { runtimeId: string }>({ runtimeId: 'codex', model: 'gpt-5.5', reasoningEffort: 'high' });
    return (
      <div onKeyDown={outer}>
        <ModelMenu agents={agents} settings={settings} open={open} onOpenChange={setOpen} onChange={(next) => { onChange(next); setSettings({ ...next, runtimeId: next.runtimeId! }); }} />
      </div>
    );
  }
  render(<Menu />);
  return { onChange, outer };
}
const trigger = () => screen.getByRole('button', { name: /^Model: / });
const find = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Find a model' });

it('is worked from the keyboard: typing finds, Enter chooses, and the focus goes back', () => {
  const { onChange } = show();
  expect(trigger().getAttribute('aria-label')).toBe('Model: GPT-5.5 in Codex, effort High');
  fireEvent.click(trigger());
  expect(document.activeElement).toBe(find());
  // It opens on the model in use.
  expect(document.getElementById(find().getAttribute('aria-activedescendant')!)?.textContent).toBe('GPT-5.5');
  fireEvent.change(find(), { target: { value: 'claude' } });
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Opus']);
  fireEvent.keyDown(find(), { key: 'Enter' });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runtimeId: CLAUDE_ID, model: 'opus' }));
  expect(document.activeElement).toBe(trigger());
  expect(trigger().getAttribute('aria-label')).toBe('Model: Opus in Claude');
});

it('closes on Escape alone, not with what stands around it', () => {
  const { onChange, outer } = show();
  fireEvent.click(trigger());
  fireEvent.keyDown(find(), { key: 'Escape' });
  expect(trigger().getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger());
  expect([onChange.mock.calls, outer.mock.calls]).toEqual([[], []]);
});

it('changes the effort of the model in use with the arrow keys', () => {
  const { onChange } = show();
  fireEvent.click(trigger());
  const efforts = within(screen.getByRole('radiogroup', { name: 'Effort' }));
  const high = efforts.getByRole('radio', { name: 'High', checked: true });
  high.focus();
  fireEvent.keyDown(high, { key: 'ArrowLeft' });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'gpt-5.5', reasoningEffort: 'low' }));
  expect(document.activeElement).toBe(efforts.getByRole('radio', { name: 'Low', checked: true }));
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
  const claude = within(screen.getByRole('listbox', { name: 'Models' })).getAllByRole('button', { name: 'Show its models' }).at(-1)!;
  await act(async () => { fireEvent.click(claude); });
  expect(discover).toHaveBeenLastCalledWith(CLAUDE_ID);
});

it('puts the models used last on top of a long list, and only there', () => {
  const many = Array.from({ length: 14 }, (_, index) => makeModel('codex', `model-${index}`));
  show({ ...chatAgents(), models: many });
  fireEvent.click(trigger());
  fireEvent.click(screen.getByRole('option', { name: 'model-9' }));
  fireEvent.click(trigger());
  expect(within(screen.getByRole('group', { name: 'Recent' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['model-9 in Codex']);
});
