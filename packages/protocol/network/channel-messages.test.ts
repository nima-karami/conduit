import { expect, it } from 'vitest';
import { httpDown, localhostUp, terminalDown, terminalUp } from './channel-messages';

const id = crypto.randomUUID();

it('takes an http-cancel that names a request and nothing else', () => {
  expect(localhostUp.safeParse({ t: 'http-cancel', id }).success).toBe(true);
  for (const bad of [{ id: 'one' }, { id, path: '/' }, {}])
    expect(localhostUp.safeParse({ t: 'http-cancel', ...bad }).success).toBe(false);
});

it('carries Set-Cookie as a list, one cookie to an entry', () => {
  const reply = { id, status: 200, headers: {} };
  expect(httpDown.safeParse({ ...reply, setCookie: ['a=1', 'b=2'] }).success).toBe(true);
  for (const setCookie of ['a=1', [1], ['x'.repeat(16_385)], Array(65).fill('a=1')])
    expect(httpDown.safeParse({ ...reply, setCookie }).success).toBe(false);
});

it('takes a bounded Cookie on a WebSocket open', () => {
  const open = { t: 'ws-open', id, path: '/', protocols: [] };
  expect(localhostUp.safeParse({ ...open, cookie: 'a=1; b=2' }).success).toBe(true);
  for (const cookie of [1, ['a=1'], 'x'.repeat(16_385)])
    expect(localhostUp.safeParse({ ...open, cookie }).success).toBe(false);
});

it('takes a terminal of 1 to 1000 whole cells a side, from either end', () => {
  const messages = [
    { schema: terminalUp, message: { t: 'attach' } },
    { schema: terminalUp, message: { t: 'resize' } },
    { schema: terminalDown, message: { t: 'snapshot', data: '' } },
    { schema: terminalDown, message: { t: 'size' } },
  ];
  for (const { schema, message } of messages)
    for (const side of ['cols', 'rows']) {
      const takes = (value: number) =>
        schema.safeParse({ ...message, cols: 80, rows: 24, [side]: value }).success;
      expect([1, 1000].map(takes)).toEqual([true, true]);
      expect([0, 1001, 1.5].map(takes)).toEqual([false, false, false]);
    }
});
