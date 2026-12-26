import type { ReactNode } from 'react';
import { NetworkStoreContext } from '../../../packages/client/shell/seams';
import { answeringNetwork } from './network';

export const id = '00000000-0000-4000-8000-000000000001';
export const account = {
  id,
  name: 'Alex',
  email: 'alex@example.com',
  providers: ['github'],
  passkeys: [{ id: 'key', name: 'Mac', addedAt: Date.UTC(2026, 10, 3) }],
  devices: [],
  owned: [],
};
const answers = {
  'GET account': account,
  'GET desktop/:id': { name: 'Laptop', system: 'linux', expiresAt: 0, addsMachine: true },
  'POST desktop/:id/options': null,
  // A link to nowhere, so that opening it leaves the story in place.
  'POST desktop/:id/approve': { code: 'KDRT-7PWN', open: '#conduit' },
  'GET join/:code': {
    name: 'Workstation',
    system: 'linux',
    startedAt: Date.now() - 61_000,
    expiresAt: 0,
    from: { address: '203.0.113.9', same: true },
  },
};
/** A page of its own, with what the Cloud answers it. */
export const withAnswers = (
  page: ReactNode,
  over: Partial<Record<keyof typeof answers, unknown>> = {},
) => (
  <NetworkStoreContext value={answeringNetwork({ ...answers, ...over })}>
    {page}
  </NetworkStoreContext>
);
