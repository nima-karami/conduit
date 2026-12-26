import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Space } from './agent-tree';
import type { AGENTS_STR } from './agents-strings';

export interface SpaceItem {
  readonly path: string;
  readonly name: string;
  readonly kind: keyof typeof AGENTS_STR.kinds;
}

const SKILL = /(?:^|\/)([^/]+)\/SKILL\.md$/i;
const within = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/** What the network's Library gives this space, by its collections. Null when it can't be read now. */
export async function readSpaceLibrary(
  cloud: CloudCaller,
  space: Pick<Space, 'id' | 'network'>,
  signal: AbortSignal,
): Promise<readonly SpaceItem[] | null> {
  const [current, collections] = await Promise.all([
    cloud.library(space.network, 'GET current', { signal }),
    cloud.library(space.network, 'GET collections', { signal }),
  ]);
  const refused = [current, collections].find((result) => !result.ok);
  if (refused && !refused.ok) return refused.error === 'no_access' ? [] : null;
  if (!current.ok || !collections.ok || !current.value) return [];
  const paths = collections.value
    .filter((collection) => collection.spaces.includes(space.id))
    .flatMap((collection) => collection.paths);
  if (paths.length === 0) return [];
  const tree = await cloud.library(space.network, 'GET versions/:n/tree', {
    params: { n: String(current.value.n) },
    signal,
  });
  if (!tree.ok) return tree.error === 'no_access' ? [] : null;

  const given = tree.value.filter((entry) => paths.some((path) => within(entry.path, path)));
  // A skill is one item however many files it has.
  const skills = given.flatMap(({ path }) => {
    const name = SKILL.exec(path)?.[1];
    return name ? [{ path, name, folder: path.slice(0, path.lastIndexOf('/')) }] : [];
  });
  return [
    ...given
      .filter(({ path }) => !skills.some(({ folder }) => within(path, folder)))
      .map(({ path, kind }) => ({ path, kind, name: path.slice(path.lastIndexOf('/') + 1) })),
    ...skills.map(({ path, name }) => ({ path, name, kind: 'skill' as const })),
  ];
}
