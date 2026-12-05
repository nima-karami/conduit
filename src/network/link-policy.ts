import { GUEST_CAPABILITIES, type HelloFrame, type LinkFrame } from '../contracts/link-protocol';
import type { Capabilities, LinkTrust } from '../contracts/remote-principal';
import type { LinkRecord } from './link-file';

function guestPayload(type: LinkFrame['t']): boolean {
  return type === 'msg' || type === 'ack' || type === 'receipt' || type === 'guest.directory';
}

function policyFor(guest: boolean) {
  return {
    monitor: !guest,
    advertised: (caps: Capabilities): Capabilities =>
      guest ? { ...GUEST_CAPABILITIES, messaging: caps.messaging } : caps,
    admits: (type: LinkFrame['t']): boolean => !guest || guestPayload(type),
    wireReason: <R extends string | null | undefined>(reason: R): R | null =>
      guest && reason !== 'rate_limited' ? null : reason,
    matchesIdentity: (record: LinkRecord, hello: HelloFrame): boolean =>
      hello.machineId === record.machineId &&
      hello.serverKey === record.serverKey &&
      (record.transport === 'ssh' ||
        guest ||
        hello.ownerKey === record.ownerKey ||
        (record.ownerTransfer === 'send' && hello.ownerKey === null)),
  };
}

const ownPolicy = policyFor(false);
const guestPolicy = policyFor(true);
export function linkPolicy(link: { trust: LinkTrust }) {
  return link.trust === 'guest' ? guestPolicy : ownPolicy;
}

export function dialable(record: LinkRecord): boolean {
  return record.trust === 'guest'
    ? record.guestRole === 'joiner'
    : record.transport === 'tls' || record.ssh !== null;
}

export function listens(record: LinkRecord): boolean {
  return record.trust === 'guest' ? record.guestRole === 'opener' : record.transport === 'tls';
}
