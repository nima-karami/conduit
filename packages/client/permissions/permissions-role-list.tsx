import type { Profile, ProfileId } from '@conduit/workspace/conduit-mcp/policy-types';
import { TOOL_GROUPS } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { LibraryConfig } from '@conduit/workspace/contracts/library';
import { type KeyboardEvent, useRef } from 'react';
import { roleCollectionNames } from '../library/library-browser';
import { useSlidingFill } from '../motion/sliding-fill';
import { groupCounts, groupState, groupText } from './permissions-role-summary';
import { ROLES_STR, TOOLS_STR } from './permissions-strings';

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
  libraryHere: boolean;
  libraryConfig?: LibraryConfig;
}

const STR = ROLES_STR;

export function PermissionsRoleList({
  profiles,
  selectedId,
  usage,
  newAgentRole,
  readOnly,
  onSelect,
  onNew,
  compact = false,
  libraryHere,
  libraryConfig,
}: PermissionsRoleListProps) {
  const listRef = useRef<HTMLElement>(null);
  useSlidingFill(listRef, '.permissions-role-list__row[aria-current="true"]');
  const onKeyDown = (event: KeyboardEvent, profile: Profile) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect(profile);
  };
  return (
    <section
      ref={listRef}
      className={
        compact ? 'permissions-role-list permissions-role-list--compact' : 'permissions-role-list'
      }
      aria-label={STR.title}
    >
      <div className="permissions-role-list__heading">
        <h3>{STR.title}</h3>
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
            {libraryHere && <th scope="col">{STR.columns.library}</th>}
            {TOOL_GROUPS.map(({ group }) => (
              <th scope="col" key={group} className="permissions-role-list__group">
                {TOOLS_STR.group[group]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {profiles.map((profile) => (
            <tr
              key={profile.id}
              className="permissions-role-list__row"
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
              {libraryHere && <td>{roleCollectionNames(libraryConfig, profile.id)}</td>}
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
