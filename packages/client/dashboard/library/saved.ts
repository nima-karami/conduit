import type { Directory } from '@conduit/protocol/network/directory';
import type { LibraryCopyCalls } from '@conduit/workspace/contracts/client-host';
import type { Loaded } from './data';

/** A copy that can't be read is no copy: the person then sees why the Cloud's answer failed. */
const read = (calls: LibraryCopyCalls, network?: string) =>
  calls.copy({ network }).catch(() => null);

export async function savedLibrary(
  calls: LibraryCopyCalls,
  network: string,
): Promise<Loaded | null> {
  const copy = await read(calls, network);
  if (!copy) return null;
  const { head, collections, entries, updated } = copy;
  return { head, collections, entries, roles: [], savedAt: updated };
}

/** Enough to choose a network with, for a window that came up without Conduit Cloud. */
export async function savedDirectory(calls: LibraryCopyCalls): Promise<Directory | null> {
  const copy = await read(calls);
  if (!copy) return null;
  return {
    revision: 0,
    me: copy.person,
    networks: copy.networks,
    machines: [],
    sessions: [],
    connections: [],
    spaces: [],
    people: [],
  };
}
