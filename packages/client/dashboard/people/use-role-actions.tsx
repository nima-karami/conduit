import type { Role } from '@conduit/protocol/network/access';
import { useState } from 'react';
import type { MenuEntry } from '../../components/context-menu';
import { removingRow } from '../../components/row-removal';
import { SelectField } from '../../components/select-field';
import { AccountDialog } from '../../pages/account-dialog';
import { isBelow, type Person } from '../../sharing/access';
import { edited } from '../../sharing/cloud-values';
import { useNetworkStore } from '../../shell/seams';
import { ROLES_STR as STR } from './people-strings';
import { RoleDialog } from './role-dialog';
import { roleLoss } from './role-loss';
import type { PeopleNetwork } from './use-people';

export const holders = (here: PeopleNetwork, role: Role): readonly Person[] =>
  here.people.filter((one) => here.roleOf(one)?.id === role.id);

/** What can be done with a role, and the dialogs that do it. */
export function useRoleActions(
  here: PeopleNetwork,
  /** The header asked for a new one. */
  adding: boolean,
  onAdded: () => void,
) {
  const [open, setOpen] = useState<{ role?: Role; from?: Role } | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const manages = here.may('roles.manage');
  const editable = (role: Role) => manages && !role.builtIn && isBelow(role, here.mine);
  const edit = (role: Role) => setOpen({ role });
  const shown = open ?? (adding ? {} : null);
  return {
    manages,
    editable,
    edit,
    menu: (role: Role): MenuEntry[] => [
      ...(editable(role) ? [{ label: STR.editAction, onClick: () => edit(role) }] : []),
      { label: STR.duplicate, onClick: () => setOpen({ from: role }) },
      ...(editable(role)
        ? [{ label: STR.delete, danger: true, onClick: () => setDeleting(role) }]
        : []),
    ],
    dialogs: (
      <>
        {shown && (
          <RoleDialog
            network={here.network.id}
            mine={here.mine}
            {...shown}
            people={shown.role ? holders(here, shown.role) : []}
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
            having={holders(here, deleting).length}
            onClose={() => setDeleting(null)}
          />
        )}
      </>
    ),
  };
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
            removingRow(role.id);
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
