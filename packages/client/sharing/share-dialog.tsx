import type { Grant, Level, Resource, Role } from '@conduit/protocol/network/access';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { Folder as IconFolder } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { PersonMark } from '../components/person-mark';
import { SelectField } from '../components/select-field';
import { Toggle } from '../components/toggle';
import { SpaceMark } from '../dashboard/agents/space-mark';
import { problem } from '../pages/entry-page';
import { ENTRY_STR } from '../pages/entry-strings';
import { useDirectory, useNetworkStore } from '../shell/seams';
import {
  highest,
  levelsOf,
  lowest,
  type Named,
  nameOf,
  type Person,
  roleIn,
  within,
} from './access';
import { edited, useGrants, useRoles } from './cloud-values';
import { ConfirmControl } from './confirm-control';
import { FormDialog, useCloseTo } from './form-dialog';
import { atLevel, bestRole, changeAccess, grantsOn, type HeldAccess, heldBy } from './held-access';
import { InSpace } from './in-space';
import { LevelField } from './level-field';
import { PeopleField } from './people-field';
import { AgentsToo, LevelIcon, ResourceGlyph } from './resource-glyph';
import { SHARING_STR as STR } from './sharing-strings';
import { useKeptFocus } from './use-kept-focus';

export function ShareDialog({
  on,
  to,
  folder,
  onClose: onClosed,
}: {
  on: Resource;
  /** Someone picked before it opened. */
  to?: string;
  /** Of a session. The Cloud never learns paths, so whoever opens this has to know it. */
  folder?: string;
  onClose(): void;
}) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const roles = useRoles();
  const grants = useGrants();
  const [ids, setIds] = useState<readonly string[]>(to ? [to] : []);
  /** Null until something is chosen here: then it starts from what the people picked have. */
  const [wanted, setWanted] = useState<Level | null>(null);
  const [agentsWanted, setAgentsWanted] = useState<boolean | null>(null);
  /** What was asked for whom, of what failed last. */
  const [refused, setRefused] = useState<ReadonlyMap<string, HeldAccess>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<{
    people: readonly string[];
    run(): Promise<NetworkResult<unknown>>;
  } | null>(null);
  const agentsId = useId();
  const onClose = useCloseTo(onClosed);

  const what = directory && nameOf(directory, on);
  const space = on.kind === 'space' ? directory?.spaces.find(({ id }) => id === on.id) : undefined;
  const networks = useMemo(
    () => (space ? [space.network] : (directory?.networks.map(({ id }) => id) ?? [])),
    [space, directory],
  );
  const people = useMemo(
    () =>
      directory?.people.filter(
        (person) =>
          person.id !== directory.me &&
          networks.some((network) => roleIn(person, network) !== undefined),
      ) ?? [],
    [directory, networks],
  );
  if (!directory || !what)
    return (
      <FormDialog
        title={STR.share}
        action={STR.share}
        ready={false}
        busy={false}
        error={STR.gone}
        onSubmit={() => {}}
        onClose={onClose}
      >
        {null}
      </FormDialog>
    );

  const picked = ids.flatMap((id) => people.find((person) => person.id === id) ?? []);
  const reason = (level: Level) => {
    for (const person of picked) {
      const best = bestRole(person, networks, roles.value);
      if (best && !within(level, best.role.maxLevel)) return STR.tooHigh(person.name, best.role);
    }
    return null;
  };
  const grantsTo = (person: Person) =>
    grantsOn(grants.value ?? [], on).filter((grant) => grant.to === person.id);
  const heldOf = (person: Person) => heldBy(grantsTo(person));
  const first =
    wanted ??
    (picked.length > 0 ? lowest(picked.map((person) => heldOf(person)?.level ?? 'view')) : 'view');
  const levels = levelsOf(on);
  const level = levels.findLast((one) => within(one, first) && reason(one) === null) ?? 'view';
  const agentsToo =
    agentsWanted ??
    (picked.length > 0 && picked.every((person) => (heldOf(person)?.agents ?? null) !== null));

  function pick(next: readonly Person[]) {
    setIds(next.map(({ id }) => id));
    const [only] = next;
    if (next.length !== 1 || !only) return;
    // Of those it failed for, the fields go on asking what they ask for this person among the others.
    const asked =
      refused.has(only.id) && picked.includes(only)
        ? changes.find(({ person }) => person === only)
        : refused.get(only.id);
    if (asked) start(asked);
    else if (heldOf(only)) {
      setWanted(null);
      setAgentsWanted(null);
    }
  }
  /** With one person picked the fields speak for them alone. */
  function start(from: HeldAccess) {
    setWanted(from.level);
    setAgentsWanted(from.agents === from.level ? true : from.agents ? null : false);
  }
  /** Who gets something else than they have. One level for several people lowers nobody. */
  const changes = picked.flatMap((person) => {
    const held = heldOf(person);
    const several = picked.length > 1 && held !== undefined;
    const to = several ? highest([held.level, level]) : level;
    const keep = agentsWanted === null || (several && !agentsWanted);
    const next: HeldAccess =
      keep && held ? atLevel(held, to) : { level: to, agents: agentsToo ? to : null };
    if (held && held.level === next.level && held.agents === next.agents) return [];
    return [{ person, held, ...next }];
  });
  const warned = changes.filter(
    (one) =>
      one.level !== 'view' &&
      !(
        one.held &&
        within(one.level, one.held.level) &&
        (!one.agents || (one.held.agents && within(one.agents, one.held.agents)))
      ),
  );

  const ask = (person: Person, wanted: HeldAccess | null) =>
    changeAccess(cloud, {
      on,
      person,
      held: grantsTo(person),
      wanted,
      networks,
      roles: roles.value,
      rolesError: roles.error,
    });

  async function give(): Promise<NetworkResult<unknown>> {
    setBusy(true);
    setError(null);
    const answers = await Promise.all(
      changes.map(async (change) => {
        return { ...change, answer: await ask(change.person, change) };
      }),
    );
    edited();
    setBusy(false);
    const failed = answers.filter(({ answer }) => !answer.ok);
    const [first] = failed;
    if (!first || first.answer.ok) {
      onClose();
      return { ok: true, value: null };
    }
    // Whoever has it now is in the list below, and trying again is only for the others.
    setIds(failed.map(({ person }) => person.id));
    // The fields start from whoever is picked, and that just changed: they have to keep what was asked for.
    setRefused(new Map(failed.map((one) => [one.person.id, one])));
    if (failed.length === 1) start(first);
    else setWanted(level);
    setError(
      STR.shareFailed(
        failed.map(({ person }) => person.name),
        problem(first.answer.error) ?? ENTRY_STR.failed,
      ),
    );
    return { ok: true, value: null };
  }
  function change(person: Person, held: HeldAccess, next: string) {
    const run = async () => {
      setError(null);
      const answer = await ask(person, next === 'stop' ? null : atLevel(held, next as Level));
      edited();
      if (!answer.ok) setError(problem(answer.error));
      return answer;
    };
    if (next === held.level) return;
    if (next === 'stop' || within(next as Level, held.level)) void run();
    else setWarning({ people: [person.name], run });
  }

  if (warning)
    return (
      <ConfirmControl
        people={warning.people}
        given={[what]}
        run={warning.run}
        onClose={() => setWarning(null)}
      />
    );
  return (
    <FormDialog
      title={STR.shareTitle(what.name)}
      action={STR.share}
      ready={picked.length > 0 && roles.value !== null && grants.value !== null}
      busy={busy}
      error={
        error ?? (roles.error && problem(roles.error)) ?? (grants.error && problem(grants.error))
      }
      start={<Included on={on} folder={folder} />}
      onSubmit={() => {
        if (warned.length === 0) void give();
        else setWarning({ people: warned.map(({ person }) => person.name), run: give });
      }}
      onClose={onClose}
    >
      <PeopleField people={people} picked={picked} onChange={pick} />
      {on.kind !== 'space' && (
        <>
          <LevelField
            label={STR.levels}
            levels={levels}
            value={level}
            onChange={setWanted}
            reason={reason}
          />
          {picked.length > 0 && (
            <div className="sharing__switch">
              <span id={agentsId}>{STR.agentsToo(picked.map(({ name }) => name))}</span>
              {picked.length === 1 && agentsWanted === null && (
                <LessForAgents person={picked[0]} held={heldOf(picked[0])} level={level} />
              )}
              <Toggle value={agentsToo} labelledBy={agentsId} onChange={setAgentsWanted} />
            </div>
          )}
        </>
      )}
      {space && <InSpace space={space} />}
      <Access
        what={what}
        grants={grants.value ?? []}
        roleOf={(person) => bestRole(person, networks, roles.value)?.role}
        onChange={change}
      />
    </FormDialog>
  );
}

/** The switch is on for agents who can do less than their person, so it has to say what they can do. */
function LessForAgents({
  person,
  held,
  level,
}: {
  person: Person;
  held: HeldAccess | undefined;
  level: Level;
}) {
  const now = held && atLevel(held, level);
  return now?.agents && now.agents !== now.level ? (
    <AgentsToo person={person.name} held={now} />
  ) : null;
}

function Included({ on, folder }: { on: Resource; folder?: string }) {
  if (on.kind === 'space') return null;
  const words = on.kind === 'machine' ? STR.everything : (folder ?? STR.itsFolder);
  return (
    <span className="sharing__folder" title={words}>
      <IconFolder size={14} aria-hidden />
      <span>{words}</span>
    </span>
  );
}

function Access({
  what,
  grants,
  roleOf,
  onChange,
}: {
  what: Named;
  grants: readonly Grant[];
  roleOf(person: Person): Role | undefined;
  onChange(person: Person, held: HeldAccess, next: string): void;
}) {
  const directory = useDirectory();
  const list = useRef<HTMLUListElement>(null);
  useKeptFocus(list);
  if (!directory) return null;
  const { on } = what;
  const known = (id: string) => directory.people.find((person) => person.id === id);
  const me = known(directory.me);
  /** One row for each person, whatever number of networks they have it through. */
  const rowsOf = (shared: readonly Grant[]) =>
    [...new Set(shared.map(({ to }) => to))].flatMap((to) => {
      const person = known(to);
      const held = heldBy(shared.filter((grant) => grant.to === to));
      return person && held ? [{ person, held }] : [];
    });
  const mine = grantsOn(grants, on);
  const session =
    on.kind === 'session'
      ? directory.sessions.find(
          (entry) => entry.machine === on.machine && entry.session === on.session,
        )
      : undefined;
  const space = directory.spaces.find((entry) => entry.id === session?.space);
  const machine =
    on.kind === 'session' ? nameOf(directory, { kind: 'machine', id: on.machine }) : null;
  const onMachine = machine ? grantsOn(grants, machine.on) : [];
  const through = space
    ? [...new Set([space.owner, ...space.people])].filter(
        (id) =>
          id !== directory.me &&
          !mine.some((grant) => grant.to === id) &&
          !onMachine.some((grant) => grant.to === id),
      )
    : [];
  // A space lists what is in it, so its people only come up once there are any.
  if (on.kind === 'space' && mine.length === 0) return null;
  return (
    <ul ref={list} tabIndex={-1} className="sharing__rows share__access">
      {me && (
        <li>
          <PersonMark person={me} decorative />
          <span>{STR.you}</span>
        </li>
      )}
      {rowsOf(mine).map(({ person, held }) => (
        <li key={person.id}>
          <PersonMark person={person} decorative />
          <bdi title={person.email}>{person.name}</bdi>
          <AgentsToo person={person.name} held={held} />
          <SelectField
            value={held.level}
            ariaLabel={STR.access(person.name)}
            options={accessOptions(on, roleOf(person), person.name)}
            onChange={(next) => onChange(person, held, next)}
          />
        </li>
      ))}
      {machine &&
        rowsOf(onMachine).map(({ person, held }) => (
          <li key={`${person.id} machine`}>
            <PersonMark person={person} decorative />
            <bdi title={person.email}>{person.name}</bdi>
            <span
              className="share__through"
              role="img"
              aria-label={STR.through(machine.name)}
              title={STR.through(machine.name)}
            >
              <ResourceGlyph of={machine} />
            </span>
            <AgentsToo person={person.name} held={held} />
            <LevelIcon level={lowest([held.level, 'control'])} />
          </li>
        ))}
      {space &&
        through.map((id) => {
          const person = known(id);
          return (
            person && (
              <li key={id}>
                <PersonMark person={person} decorative />
                <bdi title={person.email}>{person.name}</bdi>
                <span
                  className="share__through"
                  role="img"
                  aria-label={STR.through(space.name)}
                  title={STR.through(space.name)}
                >
                  <SpaceMark name={space.name} />
                </span>
                <LevelIcon level="view" />
              </li>
            )
          );
        })}
    </ul>
  );
}

/** What can be picked for access someone has: each level, and to end it. */
export function accessOptions(
  on: Resource,
  role: { name: string; maxLevel: Level } | undefined,
  person: string,
) {
  return [
    ...levelsOf(on).map((level) => {
      const refused = role && !within(level, role.maxLevel);
      return {
        value: level as string,
        label: STR.level[level],
        disabled: refused,
        detail: refused ? STR.tooHigh(person, role) : undefined,
      };
    }),
    { value: 'stop', label: STR.stop },
  ];
}
