import type { LibraryConfig, RoleId } from '@conduit/workspace/contracts/library';

export function collectionsForRole(config: LibraryConfig, role: RoleId | null) {
  const ids =
    role !== null && Object.hasOwn(config.roleCollections, role)
      ? (config.roleCollections[role] ?? [])
      : [];
  return config.collections.filter(({ id }) => ids.includes(id));
}
