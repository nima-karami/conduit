import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { previewSuffix } from './preview';

const html = readFileSync('apps/web/index.html', 'utf8');
it('loads an external shared App entry with no inline scripts or external network wildcard', () => {
  expect(html).toContain('src="./index.tsx"');
  expect(html).toContain("script-src 'self';");
  expect(html).toContain("connect-src 'self';");
  expect(html).not.toMatch(/<script(?![^>]* src=)/);
  const entry = readFileSync('apps/web/index.tsx', 'utf8');
  expect(entry).toContain('@conduit/client/app');
  expect(entry).toContain('connectNetworkPeer');
  expect(entry).toContain('<App network=');
});
it('accepts a preview suffix only from the deployed frame policy', () => {
  expect(
    previewSuffix(
      "default-src 'self'; frame-src https://*.preview.example.net; worker-src 'self' blob:;",
    ),
  ).toBe('preview.example.net');
  expect(previewSuffix('frame-src *;')).toBeNull();
  expect(previewSuffix('frame-src https://*.example.org https://*.other.org;')).toBeNull();
  expect(previewSuffix(null)).toBeNull();
});
it('allows blob workers and scopes deployed websocket access to the Cloud', async () => {
  const { clientPolicy } = await import('@conduit/protocol/network/content-security-policy');
  expect(html).toContain("worker-src 'self' blob:;");
  const deployed = clientPolicy('https://client.example.org', 'preview.example.net').split('; ');
  expect(deployed.filter((rule) => rule.startsWith('connect-src'))).toEqual([
    "connect-src 'self' wss://client.example.org",
  ]);
  expect(readFileSync('tools/build/esbuild.mjs', 'utf8')).toContain("worker-src 'self' blob:;");
});
it('uses the same CSP source for the web build and preview responses', async () => {
  const { clientPolicy, previewBootstrapPolicy, previewPagePolicy } = await import(
    '@conduit/protocol/network/content-security-policy'
  );
  expect(html).toContain(clientPolicy());
  expect(readFileSync('apps/web/bootstrap.html', 'utf8')).toMatch(/; frame-src 'self';/);
  const deployed = clientPolicy('https://client.example.org', 'preview.example.net');
  expect(deployed.split('; ').filter((rule) => rule.startsWith('frame-src'))).toEqual([
    'frame-src https://*.preview.example.net',
  ]);
  expect(readFileSync('apps/web/bootstrap.html', 'utf8')).toContain(previewBootstrapPolicy());
  expect(clientPolicy('https://client.example.org', 'preview.example.net')).toContain(
    "img-src 'self' data:",
  );
  expect(previewBootstrapPolicy('https://client.example.org')).toContain("frame-src 'self'");
  expect(previewPagePolicy()).toContain("connect-src 'self';");
  // A localhost page sends its forms to the machine that served it; a file's preview has nowhere to.
  expect(previewPagePolicy(true).split('; ')).toContain("form-action 'self'");
  expect(previewPagePolicy().split('; ')).toContain("form-action 'none'");
});
