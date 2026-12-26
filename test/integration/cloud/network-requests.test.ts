import { once } from 'node:events';
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createFixture } from './network-fixture';

it.each([
  ['a repeated name', (device: string) => `{"device":"x","device":"${device}"}`],
  ['a repeated name written another way', (d: string) => `{"devi\\u0063e":"x","device":"${d}"}`],
])('refuses a body with %s', async (_name, body) => {
  const f = await createFixture();
  const send = (payload: string) =>
    f.app.inject({
      method: 'POST',
      url: '/v2/challenges',
      headers: { host: 'cloud.test', 'content-type': 'application/json' },
      payload,
    });
  const device = f.a.machine;
  expect((await send(JSON.stringify({ device }))).statusCode).toBe(200);
  const response = await send(body(device));
  expect(response.statusCode).toBe(400);
  expect(response.json()).toEqual({ ok: false, error: 'invalid' });
});

it('refuses half a character, a prototype name and an empty body', async () => {
  const f = await createFixture();
  const send = (payload: string) =>
    f.app.inject({
      method: 'POST',
      url: '/v2/spaces',
      headers: {
        host: 'cloud.test',
        authorization: `Bearer ${f.a.token}`,
        'content-type': 'application/json',
      },
      payload,
    });
  const network = JSON.stringify(f.network);
  for (const payload of [
    `{"network":${network},"name":"a\\ud800"}`,
    `{"network":${network},"name":"a","__proto__":{}}`,
    '',
  ])
    expect((await send(payload)).json()).toEqual({ ok: false, error: 'invalid' });
});

it('closes once however often it is asked, dropping an open relay socket', async () => {
  const f = await createFixture();
  const socket = new WebSocket(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
    headers: { Host: 'cloud.test' },
  });
  try {
    await once(socket, 'open');
    const stopped = once(socket, 'close');
    await Promise.all([f.app.close(), f.app.close(), stopped]);
  } finally {
    socket.terminate();
  }
});
