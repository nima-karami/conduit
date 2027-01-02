import type {
  AssignmentPoint,
  Profile,
  ProfileId,
} from '@conduit/workspace/conduit-mcp/policy-types';
import { type KeyboardEvent, useRef } from 'react';

import { SelectField } from '../components/select-field';
import { IconChevron } from '../icons';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useSlidingFill } from '../motion/sliding-fill';

export interface PermissionController {
  machineId: string;
  name: string;
}

/** An entry can name a machine no rule is about any more. */
export const machineLabel = (
  machines: readonly PermissionController[] | undefined,
  id: string,
): string => machines?.find((machine) => machine.machineId === id)?.name ?? 'Removed machine';

export interface AgentRow {
  point: AssignmentPoint;
  key: string;
  title: string;
  subtitle: string;
  program?: string;
  profile: Profile | undefined;
  changes: number;
}

export interface PermissionsAgentsListProps {
  rows: readonly AgentRow[];
  machineName?: string;
  showControllers?: boolean;
  settingsPage?: boolean;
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
  compact = false,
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
> & { compact?: boolean }) {
  const onKeyDown = (event: KeyboardEvent, row: AgentRow) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect(row);
  };
  const hasProgram = rows.some((row) => row.program !== undefined);
  const roleOptions = profiles.map(({ id, name }) => ({ value: id, label: name }));
  return (
    <table
      className={
        compact
          ? 'permissions-agents-list__table permissions-agents-list__table--controllers'
          : 'permissions-agents-list__table'
      }
    >
      {!compact && (
        <thead>
          <tr>
            <th scope="col">{STR.columns.agent}</th>
            {hasProgram && (
              <th scope="col" className="permissions-agents-list__program">
                Program
              </th>
            )}
            <th scope="col">{STR.columns.role}</th>
            <th scope="col">{STR.columns.changes}</th>
          </tr>
        </thead>
      )}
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
                {row.subtitle && !compact && (
                  <span className="permissions-agents-list__subtitle">{row.subtitle}</span>
                )}
              </th>
              {hasProgram && (
                <td className="permissions-agents-list__program">{row.program ?? '—'}</td>
              )}
              {/* The pick is its own act: neither the field nor its menu selects the row. */}
              <td onClick={(event) => event.stopPropagation()}>
                <SelectField
                  ariaLabel={STR.roleFor(row.title)}
                  value={row.profile?.id ?? ''}
                  options={roleOptions}
                  disabled={
                    readOnly ||
                    !editable ||
                    (row.point.kind === 'session' && sessionRulesWritable === false)
                  }
                  onChange={(id) => onRoleChange(row, id as ProfileId)}
                />
              </td>
              {!compact && (
                <td>
                  <span className="permissions-agents-list__chip" data-changes={row.changes > 0}>
                    {STR.changes(row.changes)}
                  </span>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function PermissionsAgentsList({
  rows,
  profiles,
  selectedKey,
  readOnly,
  machineName,
  showControllers,
  settingsPage = false,
  sessionRulesWritable,
  newAgentRole,
  onNewAgentRole,
  onSelect,
  onRoleChange,
}: PermissionsAgentsListProps) {
  const listRef = useRef<HTMLElement>(null);
  useSlidingFill(listRef, '.permissions-agents-list__row[aria-current="true"]');
  const agents = rows.filter((row) => row.point.kind === 'session');
  const defaults = rows.filter(
    (row) =>
      row.point.kind !== 'session' &&
      (!settingsPage || row.point.kind !== 'default') &&
      (!showControllers || row.point.kind !== 'peer'),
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
      ? machineName
        ? STR.machineAgents(machineName)
        : STR.hereAgents
      : STR.title;
  return (
    <section ref={listRef} className="permissions-agents-list" aria-label={title}>
      <h3 className={settingsPage ? 'sr-only' : undefined}>{title}</h3>
      <div className="permissions-agents-list__new">
        <span aria-hidden="true">{STR.newAgentsStartWith}</span>
        <SelectField
          ariaLabel={STR.newAgentsStartWith}
          value={newAgentRole}
          options={profiles.map(({ id, name }) => ({ value: id, label: name }))}
          disabled={readOnly}
          onChange={(id) => onNewAgentRole(id as ProfileId)}
        />
      </div>
      {agents.length === 0 ? <p>{STR.empty}</p> : <AgentTable rows={agents} {...table} />}
      {defaults.length > 0 && (
        <details className="permissions-agents-list__defaults">
          <summary>
            <IconChevron size={12} />
            {STR.defaultsByType}
          </summary>
          <AgentTable rows={defaults} {...table} />
        </details>
      )}
      {settingsPage && showControllers && controllers.length > 0 && (
        <section className="permissions-agents-list__controller">
          <h3>Agents from other machines</h3>
          <AgentTable rows={controllers} {...table} compact />
        </section>
      )}
      {!settingsPage &&
        showControllers &&
        controllers.map((controller) => (
          <section className="permissions-agents-list__controller" key={controller.key}>
            <h3>{STR.controllerAgents(controller.title, machineName ?? 'this machine')}</h3>
            <AgentTable rows={[controller]} {...table} />
          </section>
        ))}
    </section>
  );
}
