import type { Grant, Level, Role } from '@conduit/protocol/network/access';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { Lock as IconLock } from 'lucide-react';
import { useRef, useState } from 'react';
import { EmptyState } from '../../components/empty-state';
import { MenuButton } from '../../components/menu-button';
import { PersonMark } from '../../components/person-mark';
import { SelectField } from '../../components/select-field';
import { IconClose, IconMore, IconPlus } from '../../icons';
import { AccountDialog, type AccountQuestion } from '../../pages/account-dialog';
import { problem } from '../../pages/entry-page';
import {
  isBelow,
  type Named,
  nameOf,
  type Person,
  resourceKey,
  shareables,
  within,
} from '../../sharing/access';
import { AskForAccess } from '../../sharing/ask-access';
import { edited, useGrants, useRoles } from '../../sharing/cloud-values';
import { ConfirmControl } from '../../sharing/confirm-control';
import {
  atLevel,
  bestRole,
  changeAccess,
  endGrants,
  grantsOn,
  type HeldAccess,
  heldBy,
} from '../../sharing/held-access';
import { LeavingEffect } from '../../sharing/leaving-effect';
import { AgentsToo, LevelIcon, ResourceGlyph } from '../../sharing/resource-glyph';
import { accessOptions, ShareDialog } from '../../sharing/share-dialog';
import { INVITE_STR, NETWORK_STR } from '../../sharing/sharing-strings';
import { useKeptFocus } from '../../sharing/use-kept-focus';
import { DashPanel, rectOf } from '../../shell/dashboard-panel';
import { useNavigation, useNetworkStore } from '../../shell/seams';
import { PEOPLE_STR as STR } from './people-strings';
import { roleLoss } from './role-loss';
import type { PeopleNetwork } from './use-people';

type Work = () => Promise<NetworkResult<unknown>>;
type Shared = { what: Named; held: HeldAccess; grants: readonly Grant[] };

export function PersonPage({ here, id }: { here: PeopleNetwork; id: string }) {
  const { cloud } = useNetworkStore();
  const { go } = useNavigation();
  const grants = useGrants();
  const roles = useRoles();
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);
  const [warning, setWarning] = useState<{ what: Named; run: Work } | null>(null);
  const [sharing, setSharing] = useState<Named | null>(null);
  const article = useRef<HTMLElement>(null);
  useKeptFocus(article);
  const { directory, network } = here;
  const person = here.people.find((one) => one.id === id);
  if (!person) return <EmptyState variant="pane" title={STR.gone} />;
  const { me } = directory;
  const role = here.roleOf(person);
  const manages = here.manages(person);

  async function run(work: Work) {
    setError(null);
    const done = await work();
    edited();
    if (!done.ok) setError(problem(done.error));
    return done;
  }
  function change({ what, held, grants }: Shared, them: Person, next: string) {
    if (next === held.level) return;
    const work: Work = () =>
      changeAccess(cloud, {
        on: what.on,
        person: them,
        held: grants,
        wanted: next === 'stop' ? null : atLevel(held, next as Level),
        networks: networksOf(what),
        roles: roles.value,
        rolesError: roles.error,
      });
    if (next === 'stop' || within(next as Level, held.level)) void run(work);
    else setWarning({ what, run: () => run(work) });
  }
  /** When the role is no longer what they saw, the question asks about it as it is now. */
  async function giveRole(them: Person, held: Role, next: Role, changed?: string) {
    const done = await cloud.call('PATCH networks/:id/people/:person', {
      params: { id: network.id, person: them.id },
      body: { role: next.id, revision: next.revision },
    });
    edited();
    if (done.ok || done.error !== 'conflict') return done;
    const now = await cloud.call('GET networks/:id/roles', { params: { id: network.id } });
    if (!now.ok) return now;
    const fresh = (role: Role) => now.value.find(({ id }) => id === role.id) ?? role;
    askRole(them, fresh(held), fresh(next), changed);
    return done;
  }
  function askRole(them: Person, held: Role, next: Role, changed?: string) {
    const loss = roleLoss(them.name, held, next);
    setQuestion({
      title: STR.changeRoleTitle(them.name, next.name),
      body: (
        <LeavingEffect network={network.id} person={them.id}>
          {(effect) =>
            [...(changed ? [changed] : []), ...roleLoss(them.name, held, next, effect)].join('\n')
          }
        </LeavingEffect>
      ),
      confirm: {
        label: STR.changeRole,
        danger: loss.length > 0,
        own: { conflict: STR.roleChanged(next.name) },
        run: () => giveRole(them, held, next),
      },
    });
  }
  async function changeRole(them: Person, held: Role, next: Role) {
    if (roleLoss(them.name, held, next).length > 0) return askRole(them, held, next);
    setError(null);
    const done = await giveRole(them, held, next, STR.roleChanged(next.name));
    if (!done.ok && done.error !== 'conflict') setError(problem(done.error));
  }
  function askRemove(them: Person) {
    setQuestion({
      title: STR.removeTitle(them.name),
      body: (
        <LeavingEffect network={network.id} person={them.id}>
          {(effect) =>
            `${STR.removeEffect(them.name)} ${NETWORK_STR.machinesLeave(them.name, effect)}`
          }
        </LeavingEffect>
      ),
      confirm: {
        label: STR.removeAction,
        danger: true,
        run: async () => {
          const done = await cloud.call('DELETE networks/:id/people/:person', {
            params: { id: network.id, person: them.id },
          });
          edited();
          if (done.ok) go({ view: 'dashboard', section: 'people' });
          return done;
        },
      },
    });
  }

  /** One entry for each thing, whatever number of networks it is shared through. */
  const between = (by: string, to: string): Shared[] => {
    const all = (grants.value ?? []).filter((grant) => grant.by === by && grant.to === to);
    const things = new Map(all.map(({ on }) => [resourceKey(on), on]));
    return [...things.values()].flatMap((on) => {
      const what = nameOf(directory, on);
      const shared = grantsOn(all, on);
      const held = heldBy(shared);
      return what && held ? [{ what, held, grants: shared }] : [];
    });
  };
  const networksOf = ({ on }: Named) =>
    on.kind === 'space'
      ? directory.spaces.flatMap((space) => (space.id === on.id ? [space.network] : []))
      : directory.networks.map((one) => one.id);
  const reach = between(me, id);
  const shares = between(id, me);
  const locked = directory.machines.filter(
    (machine) => machine.owner === id && machine.access === 'locked',
  );
  const more = shareables(directory, network.id).filter(
    ({ on }) => !reach.some(({ what }) => resourceKey(what.on) === resourceKey(on)),
  );
  return (
    <DashPanel
      as="article"
      surface="col-1"
      shows={person.id}
      from={rectOf('.people__row[aria-current]')}
      ref={article}
      tabIndex={-1}
      className="person"
      aria-label={person.name}
    >
      <header className="person__head">
        <PersonMark person={person} decorative />
        <span className="people__who">
          <h2>{person.name}</h2>
          <span>{person.email}</span>
        </span>
        {manages ? (
          <SelectField
            ariaLabel={STR.roleOf(person.name)}
            value={role?.id ?? ''}
            options={here.roles
              .filter((one) => isBelow(one, here.mine))
              .map((one) => ({ value: one.id, label: one.name }))}
            onChange={(value) => {
              const next = here.roles.find((one) => one.id === value);
              if (role && next && next.id !== role.id) void changeRole(person, role, next);
            }}
          />
        ) : (
          <span className="person__role">{role?.name}</span>
        )}
        {manages && (
          <MenuButton
            label={STR.more}
            icon={<IconMore size={16} />}
            items={[{ label: STR.remove, danger: true, onClick: () => askRemove(person) }]}
          />
        )}
      </header>
      <p className="people__error" role="alert">
        {error ?? (grants.error && problem(grants.error))}
      </p>
      {id !== me && (
        <>
          <section className="person__reach" aria-label={STR.canReach}>
            <header>
              <h3>{STR.canReach}</h3>
              <MenuButton
                label={STR.shareWith(person.name)}
                icon={<IconPlus size={15} />}
                items={
                  more.length > 0
                    ? more.map((what) => ({
                        key: resourceKey(what.on),
                        label: what.name,
                        icon: <ResourceGlyph of={what} />,
                        wrapLabel: true,
                        onClick: () => setSharing(what),
                      }))
                    : [{ label: INVITE_STR.nothingToShare, disabled: true, onClick: () => {} }]
                }
              />
            </header>
            <ul>
              {reach.map((shared) => {
                const { what, held } = shared;
                return (
                  <li key={resourceKey(what.on)}>
                    {what.on.kind !== 'space' && <ResourceGlyph of={what} live />}
                    <bdi title={what.name}>{what.name}</bdi>
                    <AgentsToo person={person.name} held={held} />
                    <SelectField
                      ariaLabel={STR.accessTo(person.name, what.name)}
                      value={held.level}
                      options={accessOptions(
                        what.on,
                        bestRole(person, networksOf(what), roles.value)?.role,
                        person.name,
                      )}
                      onChange={(next) => change(shared, person, next)}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
          {shares.length + locked.length > 0 && (
            <section className="person__shares" aria-label={STR.sharesWithYou}>
              <header>
                <h3>{STR.sharesWithYou}</h3>
              </header>
              <ul>
                {shares.map(({ what, held, grants }) => (
                  <li key={resourceKey(what.on)}>
                    {what.on.kind !== 'space' && <ResourceGlyph of={what} live />}
                    <bdi title={what.name}>{what.name}</bdi>
                    <button
                      type="button"
                      className="iconbtn person__give-up"
                      aria-label={STR.giveUp(what.name)}
                      title={STR.giveUp(what.name)}
                      onClick={() => void run(() => endGrants(cloud, grants))}
                    >
                      <IconClose size={14} />
                    </button>
                    <LevelIcon level={held.level} />
                  </li>
                ))}
                {locked.map((machine) => (
                  <li key={machine.id}>
                    <span
                      className="sharing__level-icon"
                      role="img"
                      aria-label={STR.locked}
                      title={STR.locked}
                    >
                      <IconLock size={15} aria-hidden />
                    </span>
                    <bdi title={machine.name}>{machine.name}</bdi>
                    <AskForAccess on={{ kind: 'machine', id: machine.id }} label={STR.ask} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {question && <AccountDialog question={question} onClose={() => setQuestion(null)} />}
      {warning && (
        <ConfirmControl
          people={[person.name]}
          given={[warning.what]}
          run={warning.run}
          onClose={() => setWarning(null)}
        />
      )}
      {sharing && <ShareDialog on={sharing.on} to={id} onClose={() => setSharing(null)} />}
    </DashPanel>
  );
}
