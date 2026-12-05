import { GUEST_CAPABILITIES, type HelloFrame, type LinkFrame } from '../contracts/link-protocol';
import type { Capabilities, LinkTrust } from '../contracts/remote-principal';
import type { LinkRecord } from './link-file';

function guestPayload(type: LinkFrame['t']): boolean {
  return type === 'msg' || type === 'ack' || type === 'receipt' || type === 'guest.directory';
}

function policyFor(guest: boolean) {
  return {
    guest,
    monitor: !guest,
    capabilities: (caps: Capabilities): Capabilities => (guest ? { ...GUEST_CAPABILITIES } : caps),
    advertised: (caps: Capabilities): Capabilities =>
      guest ? { ...GUEST_CAPABILITIES, messaging: caps.messaging } : caps,
    admitsInbound: (type: LinkFrame['t']): boolean =>
      !guest ||
      guestPayload(type) ||
      type === 'call' ||
      type === 'drive.input' ||
      type === 'drive.resize' ||
      type === 'drive.open' ||
      type === 'drive.close',
    admitsOutbound: (frame: LinkFrame): boolean =>
      !guest ||
      guestPayload(frame.t) ||
      ((frame.t === 'call.result' || frame.t === 'drive.result') && !frame.ok),
    wireReason: <R extends string | null | undefined>(reason: R): R | null =>
      guest && reason !== 'rate_limited' ? null : reason,
    dialable: (record: LinkRecord): boolean =>
      (record.transport === 'tls' && record.guestRole !== 'opener') || record.ssh !== null,
    listens: (record: LinkRecord): boolean =>
      record.transport === 'tls' && record.guestRole !== 'joiner',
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
