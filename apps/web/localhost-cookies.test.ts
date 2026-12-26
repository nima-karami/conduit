import { createCookieJar } from '@conduit/protocol/network/cookie-jar';
import { expect, it } from 'vitest';
import { localhostCookies } from './localhost-cookies';

it('keeps the cookies only while somebody is signed in', () => {
  let status = 'online';
  let changed = () => {};
  const jars = localhostCookies({
    status: () => status,
    subscribe: (listener) => {
      changed = listener;
    },
  });
  jars.set('one', createCookieJar(Date.now));
  for (status of ['offline', 'loading', 'online']) changed();
  expect(jars.size).toBe(1);
  status = 'signed-out';
  changed();
  expect(jars.size).toBe(0);
});
