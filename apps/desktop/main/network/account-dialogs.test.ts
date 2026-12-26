import { expect, it, vi } from 'vitest';
import { confirmAccountAction } from './account-dialogs';

it('warns only when credentials cannot persist and respects cancellation', async () => {
  const show = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
  expect(await confirmAccountAction('start', false, show)).toEqual({ op: 'start' });
  expect(show).toHaveBeenCalledWith(
    expect.objectContaining({ detail: expect.stringContaining('keyring') }),
  );
  show.mockResolvedValue({ response: 1, checkboxChecked: false });
  expect(await confirmAccountAction('start', false, show)).toBeNull();
  expect(await confirmAccountAction('start', true, show)).toEqual({ op: 'start' });
  expect(show).toHaveBeenCalledTimes(2);
});
