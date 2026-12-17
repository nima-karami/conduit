import { type KeyboardEvent, useId, useState } from 'react';
import type { AssignmentPoint, Profile, ProfileId } from '../../src/conduit-mcp/policy-types';
import type { NetworkLinkView } from '../../src/contracts/network-state';
import { MCP_STR } from '../conduit-mcp-strings';

import { setTlsLinkDrive } from '../network-store';
import { Toggle } from './toggle';

export interface PermissionController {
  machineId: string;
  name: string;
  driveLink?: NetworkLinkView & { trust: 'own' };
}

export interface AgentRow {
  point: AssignmentPoint;
  key: string;
  title: string;
  subtitle: string;
  profile: Profile | undefined;
  changes: number;
  driveLink?: PermissionController['driveLink'];
}

export interface PermissionsAgentsListProps {
  rows: readonly AgentRow[];
  machineName?: string;
  showControllers?: boolean;
  sessionRulesWritable?: boolean;
  profiles: readonly Profile[];
  selectedKey: string | null;
  readOnly: boolean;
  newAgentRole: ProfileId;
  onNewAgentRole(id: ProfileId): void;
  onSelect(row: AgentRow): void;
  onRoleChange(row: AgentRow, id: ProfileId): void;
}

const STR = MCP_STR.sections.agents;

function AgentTable({
  rows,
  profiles,
  selectedKey,
  readOnly,
  onSelect,
  onRoleChange,
  showControllers,
  sessionRulesWritable,
}: Pick<
  PermissionsAgentsListProps,
  | 'rows'
  | 'profiles'
  | 'selectedKey'
  | 'readOnly'
  | 'onSelect'
  | 'onRoleChange'
  | 'showControllers'
  | 'sessionRulesWritable'
>) {
  const onKeyDown = (event: KeyboardEvent, row: AgentRow) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect(row);
  };
  return (
    <table className="permissions-agents-list__table">
      <thead>
        <tr>
          <th scope="col">{STR.columns.agent}</th>
          <th scope="col">{STR.columns.role}</th>
          <th scope="col">{STR.columns.changes}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const editable = showControllers || row.point.kind !== 'peer';
          return (
            <tr
              key={row.key}
              className="permissions-agents-list__row"
              tabIndex={editable ? 0 : undefined}
              aria-current={editable && row.key === selectedKey ? 'true' : undefined}
              onClick={editable ? () => onSelect(row) : undefined}
              onKeyDown={editable ? (event) => onKeyDown(event, row) : undefined}
            >
              <th scope="row">
                <span className="permissions-agents-list__title">{row.title}</span>
                <span className="permissions-agents-list__subtitle">{row.subtitle}</span>
              </th>
              <td>
                <select
                  className="selectfield"
                  aria-label={STR.roleFor(row.title)}
                  value={row.profile?.id ?? ''}
                  disabled={
                    readOnly ||
                    !editable ||
                    (row.point.kind === 'session' && sessionRulesWritable === false)
                  }
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    const next = profiles.find((profile) => profile.id === event.target.value);
                    if (next) onRoleChange(row, next.id as ProfileId);
                  }}
                >
                  {!row.profile && <option value="" />}
                  {profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <span className="permissions-agents-list__chip" data-changes={row.changes > 0}>
                  {STR.changes(row.changes)}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function TlsDrivePermission({ link }: { link: NonNullable<PermissionController['driveLink']> }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const title = STR.controllerDrive(link.name);
  async function save(on: boolean) {
    setPending(true);
    setError('');
    const result = await setTlsLinkDrive(link.machineId, on, link.editToken);
    setPending(false);
    if (result === 'conflict') setError(STR.controllerDriveConflict);
    else if (result !== 'ok') setError(STR.controllerDriveFailed);
  }
  return (
    <>
      <div className="permissions-agents-list__drive">
        <span>{title}</span>
        <Toggle
          ariaLabel={title}
          value={link.capabilities.drive}
          disabled={pending || link.state === 'identity-changed' || link.state === 'incompatible'}
          onChange={(on) => void save(on)}
        />
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function PermissionsAgentsList({
  rows,
  profiles,
  selectedKey,
  readOnly,
  machineName,
  showControllers,
  sessionRulesWritable,
  newAgentRole,
  onNewAgentRole,
  onSelect,
  onRoleChange,
}: PermissionsAgentsListProps) {
  const defaultRoleId = useId();
  const agents = rows.filter((row) => row.point.kind === 'session');
  const defaults = rows.filter(
    (row) => row.point.kind !== 'session' && (!showControllers || row.point.kind !== 'peer'),
  );
  const controllers = rows.filter((row) => row.point.kind === 'peer');
  const table = {
    profiles,
    selectedKey,
    readOnly,
    onSelect,
    onRoleChange,
    showControllers,
    sessionRulesWritable,
  };
  const title =
    machineName || (showControllers && controllers.length > 0)
      ? STR.machineAgents(machineName ?? 'this computer')
      : STR.title;
  return (
    <section className="permissions-agents-list" aria-label={title}>
      <h3>{title}</h3>
      <div className="permissions-agents-list__new">
        <label htmlFor={defaultRoleId}>{STR.newAgentsStartWith}</label>
        <select
          className="selectfield"
          id={defaultRoleId}
          value={newAgentRole}
          disabled={readOnly}
          onChange={(event) => {
            const next = profiles.find((profile) => profile.id === event.target.value);
            if (next) onNewAgentRole(next.id as ProfileId);
          }}
        >
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
      </div>
      {agents.length === 0 ? (
        <p>
          {STR.empty(profiles.find((profile) => profile.id === newAgentRole)?.name ?? newAgentRole)}
        </p>
      ) : (
        <AgentTable rows={agents} {...table} />
      )}
      {defaults.length > 0 && (
        <details className="permissions-agents-list__defaults">
          <summary>{STR.defaultsByType}</summary>
          <AgentTable rows={defaults} {...table} />
        </details>
      )}
      {showControllers &&
        controllers.map((controller) => (
          <section className="permissions-agents-list__controller" key={controller.key}>
            <h3>{STR.controllerAgents(controller.title, machineName ?? 'this computer')}</h3>
            <AgentTable rows={[controller]} {...table} />
            {controller.driveLink && <TlsDrivePermission link={controller.driveLink} />}
          </section>
        ))}
    </section>
  );
}
