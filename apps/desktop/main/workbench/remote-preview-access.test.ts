import { MAX_PREVIEW_BYTES, parsePreviewUrl } from '@conduit/workspace/preview-url';
import { describe, expect, it, vi } from 'vitest';
import {
  createRemotePreviewAliases,
  parseRemotePreviewRequest,
  previewRequestDecision,
  remotePreviewHeaders,
  remotePreviewNetworkAllowed,
  resolveRemotePreviewNetwork,
} from './remote-preview-access';

const source = 'conduit-preview://12345678/folder/index.html';
const restrictWebRTC = () => {};

type Aliases = ReturnType<typeof createRemotePreviewAliases>;

function issued(aliases: Aliases, ...asked: Parameters<Aliases['issue']>) {
  const lease = aliases.issue(...asked);
  if (!lease) throw Error('No alias was issued');
  return lease;
}

describe('remote preview authority', () => {
  it('assigns distinct origins and restricts each one to its bound window and guest', () => {
    const aliases = createRemotePreviewAliases();
    const first = issued(aliases, { window: 1, machine: 'first', channel: {} }, source);
    const second = issued(aliases, { window: 1, machine: 'second', channel: {} }, source);
    expect(first.token).not.toBe(second.token);
    expect(first.token).toMatch(/^remote[0-9a-z]{25}$/);
    expect(first.token).not.toContain('12345678');
    expect(parsePreviewUrl(first.url)).toEqual({
      token: first.token,
      segments: ['folder', 'index.html'],
    });
    expect(aliases.claim(first.token, 2, 20, restrictWebRTC)).toBe(false);
    const disableUdp = vi.fn();
    expect(aliases.claim(first.token, 1, 10, disableUdp)).toBe(true);
    expect(disableUdp).toHaveBeenCalledOnce();
    expect(aliases.claim(first.token, 1, 11, restrictWebRTC)).toBe(false);
    expect(aliases.canRead(first.token, 1, 10)).toBe(true);
    expect(aliases.canRead(first.token, 1, 11)).toBe(false);
    expect(aliases.canRead(first.token, 2, 10)).toBe(false);
    expect(aliases.canRead(second.token, 1, 10)).toBe(false);
    expect(aliases.claim(second.token, 1, 10, restrictWebRTC)).toBe(false);
  });

  it('revokes active reads on channel loss and allocates a fresh alias on return', () => {
    const aliases = createRemotePreviewAliases();
    const channel = {};
    const first = issued(aliases, { window: 1, machine: 'first', channel }, source);
    aliases.claim(first.token, 1, 10, restrictWebRTC);
    aliases.revokeChannel(channel);
    expect(first.signal.aborted).toBe(true);
    expect(aliases.isRemoteGuest(10)).toBe(true);
    expect(aliases.get(first.token)).toBeUndefined();
    expect(aliases.canRead(first.token, 1, 10)).toBe(false);
    const second = issued(aliases, { window: 1, machine: 'first', channel: {} }, source);
    expect(second.token).not.toBe(first.token);
    expect(aliases.canRead(second.token, 1, 10)).toBe(false);
  });
});

describe('remote preview protocol', () => {
  it('accepts GET and HEAD for well-formed paths only', () => {
    const url = 'conduit-preview://remote12345678/assets/main.css';
    expect(parseRemotePreviewRequest(url, 'GET')).toEqual({
      token: 'remote12345678',
      segments: ['assets', 'main.css'],
    });
    expect(parseRemotePreviewRequest(url, 'HEAD')).not.toBeNull();
    expect(parseRemotePreviewRequest(url, 'POST')).toBeNull();
    expect(
      parseRemotePreviewRequest('conduit-preview://remote12345678/assets//main.css', 'GET'),
    ).toBeNull();
  });

  it('reconstructs only the fixed response headers and enforces the file cap', () => {
    const headers = remotePreviewHeaders('text/css', 4);
    expect(Object.fromEntries(headers ?? [])).toEqual({
      'cache-control': 'no-store',
      'content-length': '4',
      'content-type': 'text/css',
      'x-content-type-options': 'nosniff',
    });
    expect(remotePreviewHeaders('made/up', 4)).toBeNull();
    expect(remotePreviewHeaders('text/css', MAX_PREVIEW_BYTES + 1)).toBeNull();
  });

  it('applies one gate to guest ownership and network permission', () => {
    const aliases = createRemotePreviewAliases();
    const lease = issued(aliases, { window: 1, machine: 'first', channel: {} }, source);
    aliases.claim(lease.token, 1, 10, restrictWebRTC);
    const request = { url: lease.url, method: 'GET', window: 1, guest: 10 };
    expect(previewRequestDecision(aliases, request, false)).toBe('allow');
    expect(previewRequestDecision(aliases, { ...request, guest: undefined }, true)).toBe('missing');
    expect(previewRequestDecision(aliases, { ...request, guest: 11 }, true)).toBe('missing');
    expect(previewRequestDecision(aliases, { ...request, url: source }, true)).toBe('missing');
    expect(previewRequestDecision(aliases, { ...request, url: 'http://127.0.0.1' }, true)).toBe(
      'blocked',
    );
    expect(previewRequestDecision(aliases, { ...request, url: 'https://example.test' }, true)).toBe(
      'allow',
    );
  });

  it('refuses a hostname if any resolved address targets the host or the lookup fails', async () => {
    const provide = async () => ['93.184.216.34', '::ffff:127.0.0.1'];
    expect(await resolveRemotePreviewNetwork('https://example.test', provide)).toBe(false);
    expect(
      await resolveRemotePreviewNetwork('https://example.test', async () => ['93.184.216.34']),
    ).toBe(true);
    expect(await resolveRemotePreviewNetwork('https://example.test', async () => [])).toBe(false);
    expect(
      await resolveRemotePreviewNetwork('https://example.test', async () => {
        throw new Error('lookup failed');
      }),
    ).toBe(false);
  });

  it('refuses local addresses even with network permission', () => {
    for (const host of [
      'localhost',
      '0.1.2.3',
      '[::ffff:127.0.0.1]',
      'a.localhost',
      '127.0.0.1',
      '169.254.0.1',
      '[::1]',
      '[fe80::1]',
      '[::ffff:7f00:1]',
    ]) {
      expect(remotePreviewNetworkAllowed('http://' + host, true), host).toBe(false);
    }
    expect(remotePreviewNetworkAllowed('https://example.test', false)).toBe(false);
    expect(remotePreviewNetworkAllowed('https://example.test', true)).toBe(true);
  });

  it.each(['192.168.1.10', '10.0.0.5', '100.64.0.1', '[fd00::1]', 'printer.local'])(
    '%s is blocked after Allow',
    (host) => {
      const aliases = createRemotePreviewAliases();
      const lease = issued(aliases, { window: 1, machine: 'first', channel: {} }, source);
      aliases.claim(lease.token, 1, 10, restrictWebRTC);
      const request = { url: `http://${host}/`, method: 'GET', window: 1, guest: 10 };
      expect(previewRequestDecision(aliases, request, true)).toBe('blocked');
    },
  );

  it.each(['192.168.1.10', '10.0.0.5', '100.64.0.1', 'fd00::1', '::ffff:10.0.0.5', 'fe80::1%eth0'])(
    'a public name that resolves to %s is blocked',
    async (address) => {
      const resolve = async () => ['93.184.216.34', address];
      expect(await resolveRemotePreviewNetwork('https://example.test', resolve)).toBe(false);
    },
  );

  it('a public address loads after Allow', async () => {
    for (const url of ['https://93.184.216.34/', 'https://[2606:4700:4700::1111]/'])
      expect(await resolveRemotePreviewNetwork(url, async () => []), url).toBe(true);
    const resolve = async () => ['93.184.216.34', '2606:4700:4700::1111'];
    expect(await resolveRemotePreviewNetwork('https://example.test', resolve)).toBe(true);
  });
});
