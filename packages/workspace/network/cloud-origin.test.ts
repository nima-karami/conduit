import { expect, it, vi } from 'vitest';
import { cloudOrigin } from './cloud-origin';

vi.mock('../../../build/cloud.json', () => ({
  default: { cloudOrigin: 'https://built-in.example' },
}));
it('uses the bundled origin only when there is no explicit Engine or Desktop override', () => {
  expect(cloudOrigin({})).toBe('https://built-in.example');
  expect(cloudOrigin({ CONDUIT_CLOUD_ORIGIN: 'https://second.example' })).toBe(
    'https://second.example',
  );
});
it.each(['http://127.0.0.1:4321', 'http://[::1]:4321', 'http://localhost:4321'])(
  'allows the local test origin %s',
  (origin) => {
    expect(cloudOrigin({ CONDUIT_CLOUD_ORIGIN: origin })).toBe(origin);
  },
);
it.each([
  '',
  'http://example.com',
  'https://user@example.com',
  'https://example.com/login',
  'http://127.0.0.1.example.com',
  'broken',
])('disables sign-in for a bad override %s', (origin) => {
  expect(cloudOrigin({ CONDUIT_CLOUD_ORIGIN: origin })).toBeNull();
});
it('ships with an address that Conduit accepts', async () => {
  const { default: shipped } = await vi.importActual<{ default: { cloudOrigin: string } }>(
    '../../../build/cloud.json',
  );
  expect(cloudOrigin({ CONDUIT_CLOUD_ORIGIN: shipped.cloudOrigin })).toBe(shipped.cloudOrigin);
});
