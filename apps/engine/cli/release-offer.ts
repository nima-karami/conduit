import { parseStrictJson } from '@conduit/protocol/strict-json';
import { SERVER_PROTOCOL_GENERATION } from '@conduit/workspace/contracts/server-protocol';
import { versionOrder } from '@conduit/workspace/contracts/version-order';
import { z } from 'zod';
import { version } from '../../../package.json';

const latest = 'https://github.com/nima-karami/conduit/releases/latest/download/conduit-lite.json';
const limit = 64 * 1024;
const platforms = z.enum(['linux-x64', 'darwin-arm64', 'win32-x64']);
const release = z.strictObject({
  version: z
    .string()
    .max(64)
    .regex(/^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}$/),
  files: z.partialRecord(
    platforms,
    z.strictObject({ name: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
  ),
});
type Target = { current: string; platform: string };
export function readOffer(input: string, { current, platform }: Target) {
  const data = release.parse(parseStrictJson(input, limit));
  for (const [key, value] of Object.entries(data.files)) {
    if (value.name !== `conduit-lite-${data.version}-${key}.tar.gz`)
      throw Error('Unexpected release archive');
  }
  const target = platforms.safeParse(platform);
  const file = target.success ? data.files[target.data] : undefined;
  const generation = SERVER_PROTOCOL_GENERATION;
  if (
    !file ||
    versionOrder({ generation, version: data.version }, { generation, version: current }) !==
      'appNewer'
  )
    return null;
  return { version: data.version, sha256: file.sha256 };
}

async function download(request: typeof fetch, signal: AbortSignal) {
  let url = new URL(latest);
  for (let hop = 0; hop < 5; hop++) {
    const response = await request(url.href, { redirect: 'manual', signal });
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        ![
          'github.com',
          'release-assets.githubusercontent.com',
          'objects.githubusercontent.com',
        ].includes(url.host)
      )
        throw Error('Unexpected release redirect');
      continue;
    }
    if (
      response.status !== 200 ||
      !response.body ||
      Number(response.headers.get('content-length')) > limit
    ) {
      await response.body?.cancel();
      throw Error('Release unavailable');
    }
    const reader = response.body.getReader();
    const buffer = new Uint8Array(limit);
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
        if (size + value.length > limit) throw Error('Release metadata too large');
        buffer.set(value, size);
        size += value.length;
      }
    } finally {
      await reader.cancel();
    }
  }
  throw Error('Too many redirects');
}

export function createReleaseOffer({
  current = version,
  platform = `${process.platform}-${process.arch}`,
  request = fetch,
}: Partial<Target> & { request?: typeof fetch } = {}) {
  let offer: ReturnType<typeof readOffer> = null;
  const lifetime = new AbortController();
  async function refresh() {
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
      const input = await download(request, signal);
      if (!signal.aborted) offer = readOffer(input, { current, platform });
    } catch {
      // An unavailable or withdrawn release must not leave an install button behind.
      offer = null;
    }
  }
  void refresh();
  const timer = setInterval(() => void refresh(), 6 * 60 * 60 * 1000);
  timer.unref();
  return {
    get: () => offer,
    close() {
      clearInterval(timer);
      lifetime.abort();
      offer = null;
    },
  };
}
