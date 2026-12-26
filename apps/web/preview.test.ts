import { createChannels } from '@conduit/protocol/network/channel';
import { previewUp } from '@conduit/protocol/network/channel-messages';
import { expect, it, vi } from 'vitest';
import { createPreviewPort, previewOrigin } from './preview';

it('a page gets only its own channel and no ambient authority over another root', async () => {
  const token = 'aaaaaaaaaaaaaaaa';
  const seen = vi.fn();
  const server = createChannels({
    first: false,
    post: (f) => client.receive(f),
    accept: (ch) => {
      ch.onMessage(async (body) => {
        const request = previewUp.parse(JSON.parse(body));
        seen(ch.name, request.path);
        await ch.send(
          JSON.stringify({
            id: request.id,
            status: 200,
            headers: {
              'Content-Type': 'text/html',
              'Access-Control-Allow-Origin': '*',
              'Set-Cookie': 'bad=x',
            },
          }),
        );
        await ch.send(JSON.stringify({ id: request.id, body: btoa('test'), more: false }));
      });
    },
  });
  const client = createChannels({
    first: true,
    post: (f) => server.receive(f),
    accept: () => {
      throw Error();
    },
  });
  const channel = client.open('preview', token);
  const port = createPreviewPort(channel);
  const ask = (path: string) =>
    new Promise<Response>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (e) => {
        port1.close();
        resolve(new Response(e.data.body, e.data));
      };
      port.postMessage({ path, method: 'GET', token: 'bbbbbbbbbbbbbbbb' }, [port2]);
    });
  try {
    const result = await ask('/index.html');
    expect(await result.text()).toBe('test');
    expect(result.headers.get('content-security-policy')).toContain("connect-src 'self';");
    expect(result.headers.has('set-cookie')).toBe(false);
    expect(result.headers.has('access-control-allow-origin')).toBe(false);
    expect(result.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    for (const path of [
      'https://client.localhost/',
      '//other.localhost/',
      '/../secret',
      '/%2e%2e/secret',
      '/a%2fb',
      '/__conduit/bootstrap.js',
    ]) {
      expect((await ask(path)).ok).toBe(false);
    }
    expect(seen.mock.calls).toEqual([[token, '/index.html']]);
  } finally {
    channel.close();
    port.close();
  }
});
it('a workspace gets a fresh opaque host independent of its token', () => {
  const a = previewOrigin('localhost:4040', 'http://client.localhost:4040');
  expect(a).toMatch(/^http:\/\/[a-f0-9-]+\.localhost:4040$/);
  expect(previewOrigin('localhost:4040', 'http://client.localhost:4040')).not.toBe(a);
  expect(() => previewOrigin('preview.example.org', 'http://client.example.org')).toThrow();
  expect(() => previewOrigin('', 'https://example.invalid')).toThrow();
});
