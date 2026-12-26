import { LOCAL_PATH_BATCH, type ServerMethods } from '@conduit/workspace/contracts/server-protocol';

type Describe = ServerMethods['workbench.describePaths'];

/** Older histories can have more paths than a single request can carry. */
export async function describeLocalPaths(
  paths: readonly string[],
  describe: (request: Describe['params']) => Promise<Describe['result']>,
  findRepos = false,
): Promise<Describe['result']> {
  const results: Describe['result'] = [];
  for (let offset = 0; offset < paths.length; offset += LOCAL_PATH_BATCH) {
    results.push(
      ...(await describe({
        paths: paths.slice(offset, offset + LOCAL_PATH_BATCH),
        ...(findRepos && { findRepos }),
      })),
    );
  }
  return results;
}
