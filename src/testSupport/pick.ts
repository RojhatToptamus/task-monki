import { act, fireEvent, screen } from '@testing-library/react';

/** Chooses in a control that opens the list of choices, as a person does with the pointer. */
export async function pick(control: HTMLElement, option: string | RegExp): Promise<void> {
  await act(async () => { fireEvent.click(control); });
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: option })); });
}
