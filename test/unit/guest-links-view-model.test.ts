import { describe, expect, it } from 'vitest';
import {
  canRetryGuestJoin,
  canShareGuestLink,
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

  it('shows connecting while the early join id awaits its first matching state', () => {
    expect(pairingDialogStage('new-join', 'previous', 'done', undefined)).toBe('connecting');
    expect(pairingDialogStage('new-join', 'new-join', 'confirm', undefined)).toBe('confirm');
  });

  it('keeps a replaced invite visible as cancelled and allows a failed join to retry', () => {
    expect(pairingDialogStage('first', 'second', 'showing-code', 'first')).toBe('cancelled');
    expect(canRetryGuestJoin('join', 'wrong-code')).toBe(true);
    expect(canRetryGuestJoin('invite', 'cancelled')).toBe(false);
    expect(canRetryGuestJoin('join', 'done')).toBe(false);
  });

  it('hides a guest removed here and keeps the peer-revoked status visible', () => {
    expect(visibleLink({ trust: 'guest', state: 'revoked', revokedBy: 'me' })).toBe(false);
    expect(visibleLink({ trust: 'guest', state: 'revoked', revokedBy: 'peer' })).toBe(true);
    expect(visibleLink({ trust: 'own', state: 'revoked', revokedBy: 'me' })).toBe(true);
  });
});
