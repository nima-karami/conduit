import { createContext } from 'react';
import type {
  LibraryCollection,
  LibraryConfig,
  LibrarySource,
  SourceStatus,
} from '../src/contracts/library';

import { formatLibraryPath } from '../src/library/library-path';

export const LibraryNavigation = createContext<LibraryCollection | undefined>(undefined);

export function collectionFileCount(
  collection: LibraryCollection,
  statuses?: Record<string, SourceStatus>,
) {
  return collection.sources.reduce((sum, source) => sum + (statuses?.[source.id]?.files ?? 0), 0);
}

export function roleCanRead(
  config: LibraryConfig | undefined,
  roleId: string,
  collectionId: string,
) {
  return config?.roleCollections[roleId]?.includes(collectionId) ?? false;
}

export function collectionReaders<T extends { id: string; name: string }>(
  config: LibraryConfig | undefined,
  roles: readonly T[],
  collectionId: string,
) {
  return roles
    .filter((role) => roleCanRead(config, role.id, collectionId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function roleCollectionNames(config: LibraryConfig | undefined, roleId: string) {
  return (
    config?.collections
      .filter(({ id }) => roleCanRead(config, roleId, id))
      .map(({ name }) => name)
      .sort((a, b) => a.localeCompare(b))
      .join(', ') || 'None'
  );
}

export function setRoleCollection(
  config: LibraryConfig,
  roleId: string,
  collectionId: string,
  enabled: boolean,
) {
  if (!config.collections.some(({ id }) => id === collectionId)) return null;
  const ids = (config.roleCollections[roleId] ?? []).filter((id) => id !== collectionId);
  return {
    ...config,
    roleCollections: {
      ...config.roleCollections,
      [roleId]: enabled ? [...ids, collectionId] : ids,
    },
  };
}

export function agentPath(collection: LibraryCollection, source: LibrarySource, rel: string) {
  return formatLibraryPath(collection.name, source.name, rel);
}

export function rowExclude(rel: string, folder: boolean) {
  const literal = rel
    .replace(/[*?[\]\\]/g, '\\$&')
    .replace(/ +$/, (spaces) => spaces.replaceAll(' ', '\\ '));
  return folder ? `/${literal}/**` : `/${literal}`;
}

export function toggleExclude(source: LibrarySource, pattern: string, enabled: boolean) {
  const remaining = source.exclude.filter((item) => item !== pattern);
  return { ...source, exclude: enabled ? [...remaining, pattern] : remaining };
}

export function matchingExclude(source: LibrarySource, rel: string) {
  const filename = rel.split('/').at(-1) ?? '';
  return source.exclude.find((pattern) => {
    const literal = rowExclude(rel, false);
    if (pattern === literal || pattern === `${literal}/**` || pattern === `${literal.slice(1)}/**`)
      return true;
    if (pattern === filename || pattern === rel) return true;
    if (
      pattern.endsWith('/**') &&
      rowExclude(rel, false).startsWith(
        pattern.startsWith('/') ? pattern.slice(0, -2) : `/${pattern.slice(0, -2)}`,
      )
    )
      return true;
    return pattern.startsWith('**/*.') && filename.endsWith(pattern.slice(4));
  });
}

export function locateSource(source: LibrarySource, path: string) {
  return { ...source, path };
}
