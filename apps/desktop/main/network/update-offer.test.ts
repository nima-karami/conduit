import { expect, it, vi } from 'vitest';
import { createUpdateOffer } from './update-offer';

it('reports the current offer on each connection and withdraws superseded versions', async () => {
  const report = vi.fn(async (_version: string | null) => {});
  const offer = createUpdateOffer(() => true, vi.fn());
  offer.changed({ type: 'updateStatus', status: 'ready', version: '1' });
  offer.connect(report);
  offer.connect(report);
  offer.changed({ type: 'updateStatus', status: 'ready', version: '2' });
  offer.changed({ type: 'updateStatus', status: 'refused', version: '2' });
  await vi.waitFor(() => expect(report.mock.calls).toEqual([['1'], ['1'], ['2'], [null]]));
});
it('only requests a guarded quit for the current installable version and rechecks after confirmation', () => {
  const quit = vi.fn();
  let installable = false;
  const offer = createUpdateOffer(() => installable, quit);
  offer.changed({ type: 'updateStatus', status: 'ready', version: '1' });
  expect(offer.request('1')).toBe(false);
  installable = true;
  expect(offer.request('other')).toBe(false);
  expect(quit).not.toHaveBeenCalled();
  expect(offer.request('1', 3)).toBe(true);
  expect(quit).toHaveBeenCalledWith('update', 3);
  expect(offer.confirmed()).toBe(true);
  offer.changed({ type: 'updateStatus', status: 'ready', version: '2' });
  expect(offer.confirmed()).toBe(false);
  expect(offer.request('1')).toBe(false);
  expect(quit).toHaveBeenCalledTimes(1);
});
it('cannot mistake an absent event version for a local install request', () => {
  const quit = vi.fn();
  const offer = createUpdateOffer(() => true, quit);
  offer.changed({ type: 'updateStatus', status: 'ready', version: '1' });
  expect(Reflect.apply(offer.request, null, [])).toBe(false);
  expect(quit).not.toHaveBeenCalled();
});
