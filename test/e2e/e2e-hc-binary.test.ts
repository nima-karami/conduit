import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveHcBinary } from './hc-binary.mjs';

const repo = join('repo', 'root');
const vendored = (exe: string) => join(repo, 'apps', 'desktop', 'packaging', 'vendor', 'hc', exe);
const pathHc = (dir: string, exe: string) => join(dir, exe);

describe('resolveHcBinary', () => {
  it.each([true, false])(
    'accepts an explicit override when vendor availability is %s',
    (available) => {
      expect(
        resolveHcBinary({
          env: { CONDUIT_HC_BINARY: 'override', PATH: 'bin' },
          platform: 'win32',
          exists: () => available,
          repo,
        }),
      ).toBe('override');
    },
  );

  it('prefers the vendored hc over PATH when it exists', () => {
    expect(
      resolveHcBinary({ env: { PATH: 'bin' }, platform: 'win32', exists: () => true, repo }),
    ).toBe(vendored('conduit-hc.exe'));
  });

  it('uses the platform executable name for the vendored copy', () => {
    expect(resolveHcBinary({ env: {}, platform: 'linux', exists: () => true, repo })).toBe(
      vendored('conduit-hc'),
    );
  });

  it('never falls back to a user hc on PATH', () => {
    const second = pathHc('b', 'hc.exe');
    expect(() =>
      resolveHcBinary({
        env: { PATH: ['a', 'b', 'c'].join(process.platform === 'win32' ? ';' : ':') },
        platform: 'win32',
        exists: (p) => p === second || p === pathHc('c', 'hc.exe'),
        repo,
      }),
    ).toThrow(/run node apps\/desktop\/packaging\/fetch-runtime\.mjs/);
  });

  it('fails fast with setup instructions when the vendored engine is missing', () => {
    expect(() =>
      resolveHcBinary({ env: { PATH: 'a' }, platform: 'win32', exists: () => false, repo }),
    ).toThrow(/run node apps\/desktop\/packaging\/fetch-runtime\.mjs/);
  });
});
