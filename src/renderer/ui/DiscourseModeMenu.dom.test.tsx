import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { DiscourseModeMenu } from './DiscourseModeMenu';

function ComposerAgent() {
  const [policy, setPolicy] = useState<'CHAT' | 'NONE'>('CHAT');
  return <DiscourseModeMenu value={policy} agent={{ displayName: 'Codex' }} disabled={false} onChange={setPolicy} />;
}

it('names the answering agent, and writes without one from its last item', async () => {
  render(<ComposerAgent />);
  const trigger = screen.getByRole('button', { name: 'Answered by: Codex' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const items = await screen.findAllByRole('menuitemradio');
  expect(items.map((item) => item.textContent)).toEqual(['Codex', 'No agent']);
  fireEvent.keyDown(items[1]!, { key: 'Enter' });
  const updated = await screen.findByRole('button', { name: 'Answered by: No agent' });
  await waitFor(() => expect(document.activeElement).toBe(updated));
});
