import { expect, it, vi } from 'vitest';
import { createDesktopUpdate } from './desktop-update';

it('consumes only a current offer from the connected desktop', async () => {
  const emit = vi.fn();
  const updates = createDesktopUpdate(emit);
  expect(updates.handle(1, { version: '2.0.0', digest: 'fake' })).toBe(false);
  expect(updates.offer()).toBeNull();
  expect(updates.handle(1, { version: '2.0.0' })).toBe(true);
  updates.disconnected(2);
  expect(await updates.install('1.0.0')).toMatchObject({ ok: false });
  expect(emit).not.toHaveBeenCalled();
  expect(await updates.install('2.0.0')).toMatchObject({ ok: true });
  expect(emit).toHaveBeenCalledExactlyOnceWith(1, '2.0.0');
  expect(await updates.install('2.0.0')).toMatchObject({ ok: false });
  updates.handle(1, { version: '3.0.0' });
  updates.disconnected(1);
  expect(updates.offer()).toBeNull();
  updates.handle(2, { version: '4.0.0' });
  updates.handle(2, { version: null });
  expect(updates.offer()).toBeNull();
});
