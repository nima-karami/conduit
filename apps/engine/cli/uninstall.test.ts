import { expect, it, vi } from 'vitest';
import { removeData } from './uninstall';

const busy = () => Object.assign(Error('busy'), { code: 'EBUSY' });

it('removes the data once the terminal core lets go of its folder', async () => {
  const remove = vi.fn().mockRejectedValueOnce(busy()).mockResolvedValue(undefined);
  await removeData('/data', { remove });
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenLastCalledWith('/data', { recursive: true, force: true });
});

it('gives up after a bounded wait and says what to delete', async () => {
  const remove = vi.fn().mockRejectedValue(busy());
  await expect(removeData('/data', { remove, waitMs: 300 })).rejects.toThrow(/delete \/data\./);
});

it('does not wait on a failure that waiting cannot fix', async () => {
  const remove = vi.fn().mockRejectedValue(Object.assign(Error('denied'), { code: 'EACCES' }));
  await expect(removeData('/data', { remove })).rejects.toThrow('denied');
  expect(remove).toHaveBeenCalledTimes(1);
});
