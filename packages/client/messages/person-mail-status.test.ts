// @vitest-environment jsdom
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { PersonMailRequest } from '@conduit/protocol/network/person-mail-request';
import { afterEach, expect, it, vi } from 'vitest';
import type { NetworkStore } from '../shell/seams';
import { createPersonMailStatus } from './person-mail-status';

afterEach(() => localStorage.clear());

function fixture() {
  const person = 'sam';
  let status: ReturnType<NetworkStore['status']> = 'online';
  const listeners = new Set<() => void>();
  let returned: Array<{ id: string; to: string; why: 'delivered' | 'refused' }> = [];
  const ack = vi.fn();
  const store: NetworkStore = {
    directory: () => null,
    preferences: () => null,
    setPreferences() {},
    retry() {},
    get thisMachine() {
      return null;
    },
    status: () => status,
    origin: 'https://cloud.test',
    personMail: async () => ({ ok: true, value: {} }),
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    cloud: {
      async call(route: string, req?: { body: { ids: string[] } }) {
        switch (route) {
          case 'GET account':
            return { ok: true, value: { id: person, devices: [{ current: true, id: 'browser' }] } };
          case 'GET mail/returned':
            return { ok: true, value: returned };
          case 'POST mail/ack':
            ack(req?.body.ids);
            return { ok: true, value: { removed: req?.body.ids.length } };
          default:
            throw Error(`Unexpected route ${route}`);
        }
      },
    } as unknown as CloudCaller,
  };
  return {
    person,
    store,
    ack,
    tick(next: typeof returned) {
      returned = next;
      for (const notify of listeners) notify();
    },
    signOut() {
      status = 'signed-out';
      for (const notify of listeners) notify();
    },
  };
}

const request: PersonMailRequest = {
  to: 'tower',
  session: 'reader',
  expiresAt: 10000,
  send: { op: 'send', message: 'letter', text: 'private text that must not be put in storage' },
  parts: [],
};
const names = { agent: 'Reader', machine: 'Tower' };

it('keeps a waiting receipt after the window closes, then removes it on delivery', async () => {
  const { person, store, ack, tick } = fixture();
  const first = createPersonMailStatus();
  const disconnect = first.connect(store, person);
  expect((await first.queue(request, names)).ok).toBe(true);
  expect(first.snapshot()).toMatchObject([{ id: request.send.message, state: 'waiting' }]);
  await vi.waitFor(() => expect(Object.keys(localStorage)).toHaveLength(1));
  expect(JSON.stringify(localStorage)).not.toContain(request.send.text);
  disconnect();

  const second = createPersonMailStatus();
  const close = second.connect(store, person);
  try {
    await vi.waitFor(() => expect(second.snapshot()).toMatchObject([{ state: 'waiting' }]));
    tick([
      { id: 'unrecognized', to: request.to, why: 'delivered' },
      { id: request.send.message, to: request.to, why: 'delivered' },
    ]);
    await vi.waitFor(() => expect(second.snapshot()).toEqual([]));
    expect(ack).toHaveBeenCalledExactlyOnceWith([request.send.message]);
    expect(Object.keys(localStorage)).toHaveLength(0);
  } finally {
    close();
  }
});

it('keeps a refusal visible and erases the receipt scope at sign-out', async () => {
  const { person, store, tick, signOut } = fixture();
  const mail = createPersonMailStatus();
  const close = mail.connect(store, person);
  try {
    await mail.queue(request, names);
    await vi.waitFor(() => expect(Object.keys(localStorage)).toHaveLength(1));
    tick([{ id: request.send.message, to: request.to, why: 'refused' }]);
    await vi.waitFor(() =>
      expect(mail.snapshot()).toMatchObject([{ state: 'undelivered', text: request.send.text }]),
    );
    expect(JSON.stringify(localStorage)).not.toContain(request.send.text);
    signOut();
    expect(mail.snapshot()).toEqual([]);
    expect(Object.keys(localStorage)).toHaveLength(0);
  } finally {
    close();
  }
});
