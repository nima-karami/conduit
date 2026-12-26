import { LOCAL_PATH_BATCH } from '@conduit/workspace/contracts/server-protocol';
import { expect, it, vi } from 'vitest';
import { describeLocalPaths } from './describe-local-paths';

it('describes every stored path in order even if the history exceeds one request', async () => {
  const paths = Array.from({ length: LOCAL_PATH_BATCH * 2 + 3 }, (_, i) => `/folder${i}`);
  const describe = vi.fn(async (request: { paths: string[] }) =>
    request.paths.map((path) => ({ path, kind: 'dir' as const })),
  );
  expect((await describeLocalPaths(paths, describe)).map(({ path }) => path)).toEqual(paths);
  expect(describe.mock.calls.map(([{ paths }]) => paths.length)).toEqual([
    LOCAL_PATH_BATCH,
    LOCAL_PATH_BATCH,
    3,
  ]);
});
