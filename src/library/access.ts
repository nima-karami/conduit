import type {
  CollectionId,
  LibraryConfig,
  MachineKey,
  SessionRef,
  SourceStatus,
} from '../contracts/library';

export type Assignments = ReadonlyMap<MachineKey, ReadonlyMap<string, readonly CollectionId[]>>;

export function collectionsFor(config: LibraryConfig, assignments: Assignments, ref: SessionRef) {
  const ids =
    assignments.get(ref.machine)?.get(ref.sessionId) ??
    (Object.hasOwn(config.machineDefaults, ref.machine) ? config.machineDefaults[ref.machine] : []);
  return config.collections.filter((collection) => ids.includes(collection.id));
}

export function ceilingFor(
  config: LibraryConfig,
  assignments: Assignments,
  machine: MachineKey,
  statuses: Record<string, SourceStatus>,
): number {
  const ids = new Set(
    collectionsFor(config, new Map(), { machine, sessionId: '' }).map(({ id }) => id),
  );
  for (const assigned of assignments.get(machine)?.values() ?? []) {
    for (const id of assigned) ids.add(id);
  }
  return config.collections
    .filter(({ id }) => ids.has(id))
    .flatMap(({ sources }) => sources)
    .reduce((count, { id }) => count + (statuses[id]?.files ?? 0), 0);
}
