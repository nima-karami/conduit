import { Lock as IconLock } from 'lucide-react';
import { MenuButton } from '../../components/menu-button';
import { IconCheck, IconMore } from '../../icons';
import { ROLES_STR as STR } from './people-strings';
import { upTo } from './role-dialog';
import type { PeopleNetwork } from './use-people';
import { holders, useRoleActions } from './use-role-actions';

const SHOWN = ['machines.bring', 'library.propose', 'library.approve', 'people.manage'] as const;

/** The roles on a phone. Wider windows have `RolesTable`. */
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
  const actions = useRoleActions(here, adding, onAdded);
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
            {actions.manages && <td />}
          </tr>
        </thead>
        <tbody>
          {here.roles.map((role) => {
            const editable = actions.editable(role);
            return (
              <tr key={role.id}>
                <th scope="row">
                  {editable ? (
                    <button
                      type="button"
                      className="roles__name"
                      aria-label={STR.edit(role.name)}
                      onClick={() => actions.edit(role)}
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
                <td>{holders(here, role).length}</td>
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
                {actions.manages && (
                  <td className="roles__more">
                    <MenuButton
                      label={STR.more(role.name)}
                      icon={<IconMore size={15} />}
                      items={actions.menu(role)}
                    />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {actions.dialogs}
    </div>
  );
}
