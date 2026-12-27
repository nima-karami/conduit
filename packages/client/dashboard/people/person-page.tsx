import type { Grant, Level } from '@conduit/protocol/network/access';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { Lock as IconLock } from 'lucide-react';
import { useRef, useState } from 'react';
import { EmptyState } from '../../components/empty-state';
import { MenuButton } from '../../components/menu-button';
import { PersonMark } from '../../components/person-mark';
import { SelectField } from '../../components/select-field';
import { IconClose, IconMore, IconPlus } from '../../icons';
import { useMovingRows } from '../../motion/moving-rows';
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
import { AgentsToo, LevelIcon, ResourceGlyph } from '../../sharing/resource-glyph';
import { accessOptions, ShareDialog } from '../../sharing/share-dialog';
import { INVITE_STR } from '../../sharing/sharing-strings';
import { useKeptFocus } from '../../sharing/use-kept-focus';
import { DashPanel } from '../../shell/dashboard-panel';
import { useNavigation, useNetworkStore } from '../../shell/seams';
import { PEOPLE_STR as STR } from './people-strings';
import type { PeopleNetwork } from './use-people';
import { useRoleChange } from './use-role-change';

const rowKeyOf = (element: HTMLElement) => element.dataset.row ?? null;

type Work = () => Promise<NetworkResult<unknown>>;
type Shared = { what: Named; held: HeldAccess; grants: readonly Grant[] };

export function PersonPage({
  here,
  id,
  onClose,
}: {
  here: PeopleNetwork;
  id: string;
  /** Given where it stands beside the table; a phone's page has its way back. */
  onClose?(): void;
}) {
  const { cloud } = useNetworkStore();
  const { go } = useNavigation();
  const grants = useGrants();
  const roles = useRoles();
  const [error, setError] = useState<string | null>(null);
  const roleChange = useRoleChange(here, () => go({ view: 'dashboard', section: 'people' }));
  const [warning, setWarning] = useState<{ what: Named; run: Work } | null>(null);
  const [sharing, setSharing] = useState<Named | null>(null);
  const article = useRef<HTMLElement>(null);
  useKeptFocus(article);
  const removing = useMovingRows(article, null, rowKeyOf, false, 'li[data-row]');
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
    if (next === 'stop') removing(`reach:${resourceKey(what.on)}`);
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
      // Inside the table's panel it is a column of it, with no panel of its own.
      surface={null}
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
              if (role && next && next.id !== role.id)
                void roleChange.changeRole(person, role, next);
            }}
          />
        ) : (
          <span className="person__role">{role?.name}</span>
        )}
        {manages && (
          <MenuButton
            label={STR.more}
            icon={<IconMore size={16} />}
            items={[
              { label: STR.remove, danger: true, onClick: () => roleChange.askRemove(person) },
            ]}
          />
        )}
        {onClose && (
          <button
            type="button"
            className="iconbtn person__close"
            title={STR.close}
            aria-label={STR.close}
            onClick={onClose}
          >
            <IconClose size={16} />
          </button>
        )}
      </header>
      <p className="people__error" role="alert">
        {error ?? roleChange.error ?? (grants.error && problem(grants.error))}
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
                  <li key={resourceKey(what.on)} data-row={`reach:${resourceKey(what.on)}`}>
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
                  <li key={resourceKey(what.on)} data-row={`share:${resourceKey(what.on)}`}>
                    {what.on.kind !== 'space' && <ResourceGlyph of={what} live />}
                    <bdi title={what.name}>{what.name}</bdi>
                    <button
                      type="button"
                      className="iconbtn person__give-up"
                      aria-label={STR.giveUp(what.name)}
                      title={STR.giveUp(what.name)}
                      onClick={() => {
                        removing(`share:${resourceKey(what.on)}`);
                        void run(() => endGrants(cloud, grants));
                      }}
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
      {roleChange.dialog}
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
