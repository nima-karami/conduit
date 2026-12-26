import { createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import { signRegistration } from '@conduit/protocol/network/verify';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { expect, it, vi } from 'vitest';
import { createDesktopKeys } from './desktop-keys';
import { createSignIn } from './sign-in';

it.each(['code', 'lost reply', 'timeout', 'engine', 'keys'])(
  'recovers from a failed %s at sign-in',
  async (failure) => {
    const server = await createTestCloud();
    try {
      const origin = server.origin;
      const cookie = server.signIn(server.person('Viewer').id);
      const keys = createDesktopKeys({ storage: null, file: 'unused' });
      if (failure === 'keys') vi.spyOn(keys, 'adopt').mockRejectedValueOnce(Error('unavailable'));
      const pair = await createDesktopKeys({ storage: null, file: 'unused' }).create('client');
      const proof = await signRegistration(pair, origin, Date.now());
      const leave = vi.fn(async () => ({ ok: true as const, value: undefined }));
      const open = vi.fn(async (_url: string) => {});
      const session = createSignIn({
        keys,
        origin,
        version: '1',
        system: 'linux',
        open,
        cloud: createCloudCaller({ origin, token: async () => null }),
        engine: {
          'network.state': async () => ({
            ok: true,
            value: {
              state: 'signed_out',
              engine: {
                sign: pair.sign,
                encrypt: pair.encrypt,
                proof,
                form: 'full',
                version: '1',
                name: 'Engine',
                system: 'linux',
              },
            },
          }),
          'network.adopt': async () =>
            failure === 'engine'
              ? { ok: false, error: 'conflict' }
              : { ok: true, value: undefined },
          'network.leave': leave,
        },
      });
      await session.start();
      const url = open.mock.calls[0][0];
      const headers = { origin, cookie, 'content-type': 'application/json' };
      const approval = await (
        await fetch(`${url.replace('/desktop/', '/v2/desktop/')}/approve`, {
          method: 'POST',
          headers,
          body: '{}',
        })
      ).json();
      const code = approval.value.code;
      if (failure === 'lost reply') {
        let attempts = 0;
        const send = globalThis.fetch;
        const drop = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const response = await send(input, init);
          if (String(input).endsWith('/desktop/finish') && ++attempts === 1) {
            await response.arrayBuffer();
            throw new TypeError('Connection dropped');
          }
          return response;
        });
        try {
          expect(await session.code(code)).toBe(true);
          expect(attempts).toBe(2);
        } finally {
          drop.mockRestore();
        }
        expect(session.state()).toBe('signed-in');
        expect(
          (await (await fetch(`${origin}/v2/account`, { headers })).json()).value.devices,
        ).toHaveLength(2);
      } else if (failure === 'code' || failure === 'timeout') {
        const realFetch = globalThis.fetch;
        const once = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
          String(input).endsWith('/desktop/finish')
            ? Promise.resolve(
                Response.json({
                  ok: false,
                  error: failure === 'timeout' ? 'timeout' : 'no_access',
                }),
              )
            : realFetch(input, init),
        );
        try {
          await expect(session.code('wrong')).rejects.toThrow();
          if (failure === 'timeout') {
            expect(session.state()).toBe('signed-out');
            expect(
              once.mock.calls.filter(([url]) => String(url).endsWith('/desktop/finish')),
            ).toHaveLength(2);
            return;
          }
        } finally {
          once.mockRestore();
        }
        expect(session.state()).toBe('waiting');
        expect(await session.code(code)).toBe(true);
      } else {
        await expect(session.code(code)).rejects.toThrow();
        expect(session.state()).toBe('signed-out');
        expect(await keys.load()).toBeNull();
        const account = await (await fetch(`${origin}/v2/account`, { headers })).json();
        expect(account.value.devices).toHaveLength(0);
        if (failure === 'keys') expect(leave).toHaveBeenCalledTimes(1);
      }
    } finally {
      await server.close();
    }
  },
);
