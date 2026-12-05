import { describe, expect, it } from 'vitest';
import type { NetworkLinkView } from '../../src/contracts/network-state';
import {
  canRetryGuestJoin,
  canShareGuestLink,
  guestLinkStatus,
  inviteEndpoints,
  inviteForwardingPorts,
  pairingDialogStage,
  pairingName,
  pairingStatus,
  visibleLink,
} from '../../webview/guest-links-view-model';

describe('guest links view model', () => {
  it('prefills the announced name and preserves a local edit, including an empty field', () => {
    expect(pairingName(' Ann ', null)).toEqual({ labelName: 'Ann', value: 'Ann' });
    expect(pairingName('Ann', 'Annie')).toEqual({ labelName: 'Ann', value: 'Annie' });
    expect(pairingName('Ann', '')).toEqual({ labelName: 'Ann', value: '' });
    expect(pairingName(null, null)).toEqual({ labelName: 'them', value: '' });
  });

  it('tells the correct side to remove an existing connection', () => {
    expect(pairingStatus('already-linked', 'Sam')).toBe('Remove Sam first, then retry.');
    expect(pairingStatus('peer-already-linked', 'Sam')).toBe(
      'Sam’s Conduit still has a link to you. Ask Sam to remove it.',
    );
    expect(pairingStatus('wrong-trust')).toBe("This isn't a guest invite.");
  });

  it('uses guest link state for both sharing and the compose directory', () => {
    expect(canShareGuestLink({ trust: 'guest', state: 'down' })).toBe(true);
    expect(canShareGuestLink({ trust: 'guest', state: 'identity-changed' })).toBe(false);
    expect(canShareGuestLink({ trust: 'guest', state: 'revoked' })).toBe(false);
    expect(canShareGuestLink({ trust: 'own', state: 'up' })).toBe(false);
  });

  it('shows the actual configured invite ports', () => {
    expect(
      inviteForwardingPorts([
        { linkAddress: '[fd7a::1]:60900', pairingAddress: '[fd7a::1]:60901' },
      ]),
    ).toBe('60900 and 60901');
    expect(inviteForwardingPorts([])).toBeNull();
  });

  it('keeps a replaced invite visible as cancelled and allows a failed join to retry', () => {
    expect(pairingDialogStage('first', 'second', 'showing-code')).toBe('cancelled');
    expect(canRetryGuestJoin('join', 'wrong-code')).toBe(true);
    expect(canRetryGuestJoin('invite', 'cancelled')).toBe(false);
    expect(canRetryGuestJoin('join', 'done')).toBe(false);
  });

  it('derives the pairing endpoint and preserves the dialed link endpoint', () => {
    expect(inviteEndpoints('  relay.example:47391  ')).toEqual({
      address: 'relay.example:47392',
      linkAddress: 'relay.example:47391',
    });
    expect(inviteEndpoints('[fd7a::1234]:47391')).toEqual({
      address: '[fd7a::1234]:47392',
      linkAddress: '[fd7a::1234]:47391',
    });
  });

  it.each(['relay.example', 'bad host:100', '1.2.3.4:0', '1.2.3.4:65535', 'fd7a::1234:47391'])(
    'rejects an unusable invite endpoint %s',
    (value) => expect(inviteEndpoints(value)).toBeNull(),
  );

  it('distinguishes peer revocation from a connection that went down', () => {
    const base: Pick<NetworkLinkView, 'state' | 'since' | 'revokedBy'> = {
      state: 'revoked',
      since: '2026-12-05T12:00:00Z',
      revokedBy: 'peer',
    };
    expect(guestLinkStatus(base)).toBe('Revoked by peer');
    expect(guestLinkStatus({ ...base, state: 'down', revokedBy: null })).toBe(
      `Down since ${new Date(base.since).toLocaleString()}`,
    );
  });

  it('hides a guest removed here and keeps the peer-revoked status visible', () => {
    expect(visibleLink({ trust: 'guest', state: 'revoked', revokedBy: 'me' })).toBe(false);
    expect(visibleLink({ trust: 'guest', state: 'revoked', revokedBy: 'peer' })).toBe(true);
    expect(visibleLink({ trust: 'own', state: 'revoked', revokedBy: 'me' })).toBe(true);
  });
});
