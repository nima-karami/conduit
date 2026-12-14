import { type KeyboardEvent, useContext } from 'react';
import type { Profile, ProfileId } from '../../src/conduit-mcp/policy-types';
import { TOOL_GROUPS } from '../../src/conduit-mcp/tool-policy';
import type { LibraryConfig } from '../../src/contracts/library';
import { MCP_STR } from '../conduit-mcp-strings';
import { LibraryNavigation, roleCanRead, roleCollectionNames } from '../library-browser';
import { groupCounts, groupState, groupText } from './permissions-role-summary';

export interface PermissionsRoleListProps {
  profiles: readonly Profile[];
  selectedId: ProfileId | null;
  usage: ReadonlyMap<ProfileId, number>;
  newAgentRole: ProfileId;
  readOnly: boolean;
  onSelect(profile: Profile): void;
  onNew(): void;
  /** A drawer is open beside the list: hide tool group columns (canvas D3). */
  compact?: boolean;
  libraryConfig?: LibraryConfig;
}

const STR = MCP_STR.sections.roles;

export function PermissionsRoleList({
  profiles,
  selectedId,
  usage,
  newAgentRole,
  readOnly,
  onSelect,
  onNew,
  compact = false,
  libraryConfig,
}: PermissionsRoleListProps) {
  const libraryOrigin = useContext(LibraryNavigation);
  const onKeyDown = (event: KeyboardEvent, profile: Profile) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect(profile);
  };
  return (
    <section
      className={
        compact ? 'permissions-role-list permissions-role-list--compact' : 'permissions-role-list'
      }
      aria-label={STR.title}
    >
      <div className="permissions-role-list__heading">
        <div>
          <h3>{STR.title}</h3>
          <p>{STR.intro}</p>
        </div>
        <button type="button" className="btn btn--sm" disabled={readOnly} onClick={onNew}>
          {STR.newRole}
        </button>
      </div>
      <table className="permissions-role-list__table">
        <thead>
          <tr>
            <th scope="col">{STR.columns.role}</th>
            <th scope="col">{STR.columns.type}</th>
            <th scope="col">{STR.columns.usedBy}</th>
            <th scope="col">{STR.columns.library}</th>
            {TOOL_GROUPS.map(({ group }) => (
              <th scope="col" key={group} className="permissions-role-list__group">
                {MCP_STR.tools.group[group]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {profiles.map((profile) => (
            <tr
              key={profile.id}
              className="permissions-role-list__row"
              data-library-reader={
                libraryOrigin ? roleCanRead(libraryConfig, profile.id, libraryOrigin.id) : undefined
              }
              tabIndex={0}
              aria-current={profile.id === selectedId ? 'true' : undefined}
              onClick={() => onSelect(profile)}
              onKeyDown={(event) => onKeyDown(event, profile)}
            >
              <th scope="row">
                <span className="permissions-role-list__name">{profile.name}</span>
                {profile.id === newAgentRole && (
                  <span className="permissions-role-list__tag">{STR.newAgentsStartHere}</span>
                )}
              </th>
              <td>{profile.builtIn ? STR.builtIn : STR.custom}</td>
              <td>{STR.usedByCount(usage.get(profile.id) ?? 0)}</td>
              <td>{roleCollectionNames(libraryConfig, profile.id)}</td>
              {TOOL_GROUPS.map(({ group, tools }) => {
                const counts = groupCounts(profile, tools);
                const state = groupState(counts);
                return (
                  <td key={group} className="permissions-role-list__group">
                    <span className="permissions-pill" data-state={state}>
                      {STR.pill[state]}
                    </span>
                    <span className="permissions-role-list__counts">{groupText(counts)}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
