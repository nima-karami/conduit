import type { Role } from '@conduit/protocol/network/access';
import { Lock as IconLock } from 'lucide-react';
import { useState } from 'react';
import { MenuButton } from '../../components/menu-button';
import { SelectField } from '../../components/select-field';
import { IconCheck, IconMore } from '../../icons';
import { AccountDialog } from '../../pages/account-dialog';
import { isBelow } from '../../sharing/access';
import { edited } from '../../sharing/cloud-values';
import { useNetworkStore } from '../../shell/seams';
import { ROLES_STR as STR } from './people-strings';
import { RoleDialog, upTo } from './role-dialog';
import { roleLoss } from './role-loss';
import type { PeopleNetwork } from './use-people';

const SHOWN = ['machines.bring', 'library.propose', 'library.approve', 'people.manage'] as const;
type Open = { role?: Role; from?: Role };

export function RolesPage({
  here,
  adding,
  onAdded,
}: {
  here: PeopleNetwork;
  /** The header asked for a new one. */
  adding: boolean;
  onAdded(): void;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const manages = here.may('roles.manage');
  const having = (role: Role) => here.people.filter((one) => here.roleOf(one)?.id === role.id);
  const shown = open ?? (adding ? {} : null);
  return (
    <div className="roles">
      <table>
        <thead>
          <tr>
            <th scope="col">{STR.columns.role}</th>
            <th scope="col">{STR.columns.people}</th>
            <th scope="col">{STR.columns.upTo}</th>
            {SHOWN.map((one) => (
              <th key={one} scope="col" title={STR.permission[one]}>
                {STR.columns[one]}
              </th>
            ))}
            {manages && <td />}
          </tr>
        </thead>
        <tbody>
          {here.roles.map((role) => {
            const editable = manages && !role.builtIn && isBelow(role, here.mine);
            return (
              <tr key={role.id}>
                <th scope="row">
                  {editable ? (
                    <button
                      type="button"
                      className="roles__name"
                      aria-label={STR.edit(role.name)}
                      onClick={() => setOpen({ role })}
                    >
                      {role.name}
                    </button>
                  ) : (
                    <bdi>{role.name}</bdi>
                  )}
                  {role.builtIn && (
                    <span
                      className="roles__lock"
                      role="img"
                      aria-label={STR.readyMade}
                      title={STR.readyMade}
                    >
                      <IconLock size={12} aria-hidden />
                    </span>
                  )}
                </th>
                <td>{having(role).length}</td>
                <td>{upTo(role)}</td>
                {SHOWN.map((one) => (
                  <td key={one}>
                    {role.permissions.includes(one) && (
                      <span className="roles__yes" role="img" aria-label={STR.yes}>
                        <IconCheck size={14} />
                      </span>
                    )}
                  </td>
                ))}
                {manages && (
                  <td className="roles__more">
                    <MenuButton
                      label={STR.more(role.name)}
                      icon={<IconMore size={15} />}
                      items={[
                        ...(editable
                          ? [{ label: STR.editAction, onClick: () => setOpen({ role }) }]
                          : []),
                        { label: STR.duplicate, onClick: () => setOpen({ from: role }) },
                        ...(editable
                          ? [
                              {
                                label: STR.delete,
                                danger: true,
                                onClick: () => setDeleting(role),
                              },
                            ]
                          : []),
                      ]}
                    />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {shown && (
        <RoleDialog
          network={here.network.id}
          mine={here.mine}
          {...shown}
          people={shown.role ? having(shown.role) : []}
          onClose={() => {
            setOpen(null);
            onAdded();
          }}
        />
      )}
      {deleting && (
        <DeleteRole
          here={here}
          role={deleting}
          having={having(deleting).length}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

function DeleteRole({
  here,
  role,
  having,
  onClose,
}: {
  here: PeopleNetwork;
  role: Role;
  having: number;
  onClose(): void;
}) {
  const { cloud } = useNetworkStore();
  const others = here.roles.filter((one) => one.id !== role.id && isBelow(one, here.mine));
  // The one that allows least, so nobody gains anything by default.
  const least = others.reduce<Role | undefined>(
    (low, next) => (low && low.permissions.length <= next.permissions.length ? low : next),
    undefined,
  );
  const [picked, setPicked] = useState(least?.id);
  const next = others.find(({ id }) => id === picked);
  return (
    <AccountDialog
      question={{
        title: STR.deleteTitle(role.name),
        body: having > 0 && (
          <>
            <span className="roles__replace">
              {STR.has(having)}
              <SelectField
                ariaLabel={STR.replacement}
                value={picked ?? ''}
                options={others.map(({ id, name }) => ({ value: id, label: name }))}
                onChange={setPicked}
              />
            </span>
            {next && roleLoss(having, role, next).join('\n')}
          </>
        ),
        confirm: {
          label: STR.deleteAction,
          danger: true,
          run: async () => {
            const done = await cloud.call('DELETE networks/:id/roles/:role', {
              params: { id: here.network.id, role: role.id },
              body: having > 0 ? { replacement: picked } : {},
            });
            edited();
            return done;
          },
        },
      }}
      onClose={onClose}
    />
  );
}
