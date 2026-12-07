import { describe, expect, it } from 'vitest';
import { formatGuestInvite, parseGuestInvite } from '../../src/network/guest-invite';

const addresses = [
  { linkAddress: '192.168.0.2:47390', pairingAddress: '192.168.0.2:47391' },
  { linkAddress: '[::1]:50000', pairingAddress: '[::1]:51000' },
];

describe('guest invites', () => {
  it('reads a quoted, wrapped invite with CRLF and several addresses', () => {
    const invite = formatGuestInvite(addresses, ['able', 'apple', 'art']);
    const quoted = invite
      .replace('apple art', 'apple\nart')
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\r\n');
    expect(parseGuestInvite(`Here's the invite:\r\n${quoted}\r\nSee you soon!`)).toEqual({
      addresses,
      code: 'able apple art',
    });
  });

  it('keeps a wrapped pairing endpoint with its link address', () => {
    const invite = formatGuestInvite(addresses, ['able', 'apple', 'art']);
    expect(parseGuestInvite(invite.replace(' (', '\n('))).toEqual({
      addresses,
      code: 'able apple art',
    });
  });

  it('requires exactly three pairing words', () => {
    expect(parseGuestInvite('Conduit invite\nlocalhost:47390\nable apple')).toBeNull();
    expect(parseGuestInvite('Conduit invite\nlocalhost:47390\nable apple art soon')).toBeNull();
  });
});
