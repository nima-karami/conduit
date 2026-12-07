import { GUEST_CAPABILITIES } from '../../src/contracts/link-protocol';
import type { GuestLinkRecord } from '../../src/network/link-file';

export function guestLinkRecord(overrides: Partial<GuestLinkRecord> = {}): GuestLinkRecord {
  return {
    linkId: 'guest-fixture',
    machineId: 'm-aabbccdd',
    serverKey: 'guest-key',
    name: 'Sam',
    trust: 'guest',
    guestRole: 'opener',
    addresses: [],
    capabilities: { ...GUEST_CAPABILITIES },
    fingerprint: '',
    createdAt: '2026-12-05T00:00:00.000Z',
    cert: '',
    transport: 'tls',
    ownerKey: null,
    ownerTransfer: null,
    ssh: null,
    machine: null,
    shares: [],
    spaceGrants: [],
    guestDirectory: [],
    guestShareGeneration: {},
    guestEffectiveSessionIds: [],
    ...overrides,
  };
}
