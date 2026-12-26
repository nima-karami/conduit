import { expect, it } from 'vitest';
import { createFixture } from './network-fixture';

it('accepts a delayed removal only for the signing Engine on its own Cloud, including a lost reply', async () => {
  const { a, b, app, signRemoval: sign } = await createFixture();
  const send = async (device: string, proof: string) =>
    (
      await app.inject({
        url: '/v2/engine-removals',
        method: 'POST',
        headers: { host: 'cloud.test' },
        payload: { device, proof },
      })
    ).json();
  const proof = await sign(a.machine);
  expect((await send(b.machine, proof)).ok).toBe(false);
  expect((await send(a.device, await sign(a.device))).ok).toBe(false);
  expect((await send(a.machine, await sign(a.machine, 'https://elsewhere.test'))).ok).toBe(false);
  expect((await a.engine('GET directory')).ok).toBe(true);
  expect((await send(a.machine, proof)).ok).toBe(true);
  expect((await send(a.machine, proof)).ok).toBe(true);
  expect((await a.engine('GET directory')).ok).toBe(false);
  expect((await b.engine('GET directory')).ok).toBe(true);
  expect((await a.call('GET directory')).value.machines).toEqual([]);
});

it('binds a delayed removal to the old device even after enrolling the same keys again', async () => {
  const { a, app, signRemoval } = await createFixture();
  const proof = await signRemoval(a.machine);
  const send = async (device: string) =>
    (
      await app.inject({
        url: '/v2/engine-removals',
        method: 'POST',
        headers: { host: 'cloud.test' },
        payload: { device, proof },
      })
    ).json();
  expect((await send(a.machine)).ok).toBe(true);
  const fresh = await a.computer.reenroll();
  expect(fresh).not.toBe(a.machine);
  expect((await send(a.machine)).ok).toBe(true);
  expect((await send(fresh)).ok).toBe(false);
  expect((await a.call('GET directory')).value.machines).toMatchObject([{ id: fresh }]);
});

it('limits delayed removals to 60 per minute and accepts another after the window', async () => {
  const { a, app, signRemoval, advance } = await createFixture();
  const payload = { device: a.machine, proof: await signRemoval(a.machine) };
  const send = () =>
    app.inject({
      url: '/v2/engine-removals',
      method: 'POST',
      headers: { host: 'cloud.test' },
      payload,
    });
  for (let i = 0; i < 60; i++) expect((await send()).json()).toEqual({ ok: true, value: {} });
  const blocked = await send();
  expect(blocked.statusCode).toBe(429);
  expect(blocked.json()).toMatchObject({ ok: false, error: 'limit' });
  advance(60000);
  expect((await send()).json().ok).toBe(true);
});
