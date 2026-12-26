import type { Grant, Level, Resource } from '@conduit/protocol/network/access';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import type { NetworkStore } from '../shell/seams';
import { highest, lowest, type Person, resourceKey, roleIn, within } from './access';
import type { Roles } from './cloud-values';

export interface HeldAccess {
  readonly level: Level;
  /** What their agents can do. That can be less, for they only have what a grant gives them too. */
  readonly agents: Level | null;
}

/** All that these grants give together. Someone can have one through each network both are in. */
export function heldBy(grants: readonly Grant[]): HeldAccess | undefined {
  if (grants.length === 0) return undefined;
  const agents = grants.filter((grant) => grant.agentsToo);
  return {
    level: highest(grants.map((grant) => grant.level)),
    agents: agents.length === 0 ? null : highest(agents.map((grant) => grant.level)),
  };
}

/** The same access at another level. Agents who have all their person has go along; others never gain. */
export const atLevel = (held: HeldAccess, level: Level): HeldAccess => ({
  level,
  agents: held.agents && (held.agents === held.level ? level : lowest([held.agents, level])),
});

export const grantsOn = (grants: readonly Grant[], on: Resource) =>
  grants.filter((grant) => resourceKey(grant.on) === resourceKey(on));

/** Where a grant goes: of the networks both are in, the one whose role allows the most. */
export function bestRole(
  person: Person | undefined,
  networks: readonly string[],
  roles: Roles | null,
) {
  const held = networks.flatMap((network) => {
    const id = roleIn(person, network);
    const role = roles?.get(network)?.find((one) => one.id === id);
    return role ? [{ network, role }] : [];
  });
  return held.reduce<(typeof held)[number] | null>(
    (best, next) => (best && within(next.role.maxLevel, best.role.maxLevel) ? best : next),
    null,
  );
}

interface Change {
  on: Resource;
  person: Person;
  /** Every grant they have on it. */
  held: readonly Grant[];
  /** Null ends all of it. */
  wanted: HeldAccess | null;
  /** Those it may be shared in. */
  networks: readonly string[];
  roles: Roles | null;
  /** Why the roles aren't known, when they aren't. */
  rolesError: NetworkErrorCode | null;
}

/** What to ask of the Cloud: each grant gives its own access, so none may be left that gives more. */
function asked({ person, held, networks, roles }: Change, { level, agents }: HeldAccess) {
  const all = held.map((grant) => {
    const kept = lowest([grant.level, level]);
    return {
      grant,
      network: grant.network,
      level: kept,
      agentsToo: grant.agentsToo && agents !== null && within(kept, agents),
    };
  });
  const lowered = all
    .filter((one) => one.level !== one.grant.level || one.agentsToo !== one.grant.agentsToo)
    .map(({ network, level, agentsToo }) => ({ network, level, agentsToo }));
  if (
    all.some((one) => one.level === level) &&
    (agents === null || all.some((one) => one.agentsToo && one.level === agents))
  )
    return lowered;
  // Raised where they have it already if that role allows it, for a second grant would be one more to end.
  const there = bestRole(
    person,
    held.map(({ network }) => network),
    roles,
  );
  const best =
    there && within(level, there.role.maxLevel) ? there : bestRole(person, networks, roles);
  return [
    ...lowered.filter(({ network }) => network !== best?.network),
    { network: best?.network, level, agentsToo: agents === level },
  ];
}

const together = async (
  work: readonly Promise<NetworkResult<unknown>>[],
): Promise<NetworkResult<unknown>> =>
  (await Promise.all(work)).find(({ ok }) => !ok) ?? { ok: true, value: null };

export function endGrants(cloud: NetworkStore['cloud'], grants: readonly Grant[]) {
  return together(grants.map(({ id }) => cloud.call('DELETE grants/:id', { params: { id } })));
}

export function changeAccess(cloud: NetworkStore['cloud'], change: Change) {
  const { on, person, held, wanted, rolesError } = change;
  if (!wanted) return endGrants(cloud, held);
  return together(
    asked(change, wanted).map(
      async ({ network, level, agentsToo }): Promise<NetworkResult<unknown>> =>
        network
          ? cloud.call('PUT grants', { body: { on, network, to: person.id, level, agentsToo } })
          : { ok: false, error: rolesError ?? 'no_access' },
    ),
  );
}
