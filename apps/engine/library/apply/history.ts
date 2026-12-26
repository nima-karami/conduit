import { LIBRARY_CHANGE_BYTES, type LibraryVersion } from '@conduit/protocol/network/library';
import { hasSecretBytes, safeLibraryPath } from '@conduit/protocol/network/library-policy';
import { settingsSources } from '../materializer';
import { answer, type LibraryCloud } from '../mirror';
import { blobId } from '../secret-patterns';
import type { SettingsVersion } from './plan';

// The latest approver says nothing about changes made between two machine syncs.
export async function intervening(
  cloud: LibraryCloud,
  network: string,
  after: number,
  head: LibraryVersion,
  active: () => boolean,
) {
  const history: SettingsVersion[] = [];
  if (after >= head.n - 1) return history;
  const list = await answer(cloud.library(network, 'GET history', { query: { before: head.n } }));
  let bytes = 0;
  for (const v of list.filter((v) => v.n > after && v.n < head.n).sort((a, b) => a.n - b.n)) {
    if (!active() || v.n !== after + history.length + 1) throw Error('Incomplete history.');
    const params = { n: String(v.n) };
    const tree = await answer(cloud.library(network, 'GET versions/:n/tree', { params }));
    const ids = new Map(tree.map((e) => [e.path, e]));
    const contents = new Map<string, string>();
    async function load(path: string) {
      const entry = ids.get(path);
      if (!entry || contents.has(path)) return;
      bytes += entry.size;
      if (bytes > LIBRARY_CHANGE_BYTES || !active() || !safeLibraryPath(path))
        throw Error('Review history locally.');
      const file = await answer(
        cloud.library(network, 'GET versions/:n/file', { params, query: { path } }),
      );
      const data = 'text' in file ? Buffer.from(file.text) : Buffer.from(file.base64, 'base64');
      if (
        data.length !== entry.size ||
        blobId(data) !== entry.oid ||
        hasSecretBytes(data) ||
        data.includes(0) ||
        !Buffer.from(data.toString()).equals(data)
      )
        throw Error('Invalid history.');
      contents.set(path, data.toString());
    }
    await load('materialization.json');
    for (const path of settingsSources(contents.get('materialization.json'))) await load(path);
    history.push({ ...v, read: (path) => contents.get(path) });
  }
  return history;
}
