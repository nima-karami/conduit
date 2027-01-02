import { StatusMessage } from '@conduit/ui/status-message';
import type { ActivityEntry, ActivityLookup } from '@conduit/workspace/conduit-mcp/activity-log';
import type { ActivityPage, ActivityQuery } from '@conduit/workspace/conduit-mcp/activity-query';
import { CLI_KINDS, TOOL_NAMES } from '@conduit/workspace/conduit-mcp/tool-policy';
import { split } from '@conduit/workspace/contracts/machine-id';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BackHandler } from '../agent-setup/mcp-section';
import { subscribe } from '../bridge';
import { Popover } from '../components/popover';
import { SelectField } from '../components/select-field';
import { IconFilter, IconRefresh } from '../icons';
import { Loading } from '../loading/loading';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useDisplayHandle } from '../messages/display-handle';
import { activityTime } from './permission-words';
import { type ActivityExceptionSource, PermissionsActivityWhy } from './permissions-activity-why';
import '../components/loading-places.css';
import './settings-permissions.css';

export interface ActivityScope {
  sessionId?: string;
  machineId?: string;
  item?: Pick<ActivityEntry, 'id' | 'at'>;
}

type Option = { id: string; name: string };
type Filters = {
  session: string;
  cli: NonNullable<ActivityQuery['cli']> | '';
  machine: string;
  decision: NonNullable<ActivityQuery['decision']> | '';
  action: string;
  sincePreset: string;
  since: string;
  until: string;
  lane: NonNullable<ActivityQuery['lane']> | '';
};

export function PermissionsActivity({
  sessionId,
  machineId,
  runsOn = null,
  getActivity,
  item,
  getActivityRow,
  allowOnce,
  onAddException,
  sessions = [],
  machines = [],
  registerBack,
  toolbarHost,
}: {
  sessionId?: string;
  machineId?: string;
  /** The machine whose Activity this is, null for this computer. `machineId` only filters it. */
  runsOn?: string | null;
  getActivity(query: ActivityQuery): Promise<ActivityPage | null>;
  item?: Pick<ActivityEntry, 'id' | 'at'>;
  getActivityRow?(id: string, at: string): Promise<ActivityLookup | null>;
  allowOnce?(id: string, at: string): Promise<boolean>;
  onAddException?(source: ActivityExceptionSource): void;
  sessions?: readonly Option[];
  machines?: readonly Option[];
  registerBack?(handler: BackHandler | null): void;
  toolbarHost?: HTMLElement | null;
}) {
  const fieldsId = useId();
  const display = useDisplayHandle();
  const [filters, setFilters] = useState<Filters>({
    session: sessionId ?? '',
    cli: '',
    machine: machineId ?? '',
    decision: '',
    action: '',
    sincePreset: '',
    since: '',
    until: '',
    lane: '',
  });
  const [filterAnchor, setFilterAnchor] = useState<DOMRect | null>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (filterAnchor) filterPanel.current?.querySelector<HTMLElement>('input, button')?.focus();
  }, [filterAnchor]);
  const activeFilters = Object.entries(filters).filter(
    ([key, value]) => key !== 'since' && key !== 'until' && value,
  ).length;
  const [rows, setRows] = useState<ActivityEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [writable, setWritable] = useState(true);
  const [pagination, setPagination] = useState<{ before?: string }>({});
  const [lookupError, setLookupError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [selected, setSelected] = useState<ActivityEntry | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const change = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    setPagination({});
    setSelected(null);
    setFocusIndex(0);
    setFilters((previous) => ({ ...previous, [key]: value }));
  };
  const sought = useRef(getActivityRow ? undefined : item);
  const closeWhy = () => {
    setSelected(null);
    (rowRefs.current[focusIndex] ?? heading.current)?.focus();
  };
  useEffect(() => {
    if (!registerBack) return;
    registerBack(() => {
      if (!selected) return false;
      closeWhy();
      return true;
    });
    return () => registerBack(null);
  });
  useEffect(() => {
    if (!item || !getActivityRow) return;
    let alive = true;
    void getActivityRow(item.id, item.at).then(
      (found) => {
        if (!alive) return;
        if (found?.ok) setSelected(found.row);
        else setLookupError('This Activity entry is unavailable.');
      },
      () => {
        if (alive) setLookupError('This Activity entry is unavailable.');
      },
    );
    return () => {
      alive = false;
    };
  }, [item, getActivityRow]);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    const cursor = pagination.before;
    const now = new Date();
    const since =
      filters.sincePreset === 'hour'
        ? new Date(now.getTime() - 3_600_000)
        : filters.sincePreset === 'today'
          ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
          : filters.sincePreset === 'week'
            ? new Date(now.getTime() - 7 * 86_400_000)
            : filters.sincePreset === 'custom' && filters.since
              ? new Date(filters.since)
              : null;
    const until =
      filters.sincePreset === 'custom' && filters.until ? new Date(filters.until) : null;
    void getActivity({
      ...(filters.session ? { sessionId: filters.session } : {}),
      ...(filters.cli ? { cli: filters.cli } : {}),
      ...(filters.machine ? { machineId: filters.machine } : {}),
      ...(filters.decision ? { decision: filters.decision } : {}),
      ...(filters.action.trim() ? { action: filters.action.trim() } : {}),
      ...(since && Number.isFinite(since.getTime()) ? { since: since.toISOString() } : {}),
      ...(until && Number.isFinite(until.getTime()) ? { until: until.toISOString() } : {}),
      ...(filters.lane ? { lane: filters.lane } : {}),
      ...(cursor ? { before: cursor } : {}),
      limit: 50,
    }).then(
      (page) => {
        if (!alive) return;
        if (page) setWritable(page.writable);
        if (!page || page.error) setError(page?.error ?? 'Activity could not be loaded.');
        else {
          setRows((previous) => (cursor ? [...previous, ...page.rows] : page.rows));
          const found = page.rows.find((row) => row.id === sought.current?.id);
          if (found) setSelected(found);
          sought.current = undefined;
          setNext(page.next);
        }
        setLoading(false);
      },
      () => {
        if (alive) {
          setError('Activity could not be loaded.');
          setLoading(false);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [filters, pagination, getActivity]);
  useEffect(() => {
    if (
      pagination.before ||
      filters.machine ||
      filters.lane === 'observed' ||
      filters.lane === 'note'
    )
      return;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribe((message) => {
      if (message.type !== 'mcp:activityRecorded') return;
      const { machine, id } = split(message.sessionId);
      if (machine !== runsOn || (filters.session && id !== filters.session)) return;
      if (refresh !== undefined) clearTimeout(refresh);
      refresh = setTimeout(() => setPagination({}), 200);
    });
    return () => {
      unsubscribe();
      if (refresh !== undefined) clearTimeout(refresh);
    };
  }, [filters.session, filters.machine, filters.lane, pagination.before, runsOn]);
  const sessionName = (id: string | null) =>
    sessions.find((s) => s.id === id)?.name ?? (id && display(id));
  const machineName = (id: string | null) => machines.find((m) => m.id === id)?.name;
  const actor = (row: ActivityEntry) =>
    [
      row.principal.handle &&
        (row.principal.machineId || !sessionName(row.principal.sessionId)) &&
        display(row.principal.handle, machineName(row.principal.machineId)),
      sessionName(row.principal.sessionId),
      !split(row.principal.handle ?? '').machine &&
        (machineName(row.principal.machineId) ?? (row.principal.machineId && 'another machine')),
    ]
      .filter(Boolean)
      .join(' · ') || 'Unknown';
  const namedOptions = (
    values: readonly Option[],
    current: string,
    all: string,
    unknown: string,
  ) => [
    { value: '', label: all },
    ...values.map(({ id, name }) => ({ value: id, label: name })),
    ...(current && !values.some(({ id }) => id === current)
      ? [{ value: current, label: unknown }]
      : []),
  ];
  const controls = (
    <div className="permissions-activity__header">
      <button
        type="button"
        ref={filterTrigger}
        className="iconbtn permission-filter-button"
        aria-label={activeFilters ? `Filters (${activeFilters})` : 'Filters'}
        aria-expanded={Boolean(filterAnchor)}
        aria-controls={filterAnchor ? `${fieldsId}-panel` : undefined}
        onClick={(event) =>
          setFilterAnchor(filterAnchor ? null : event.currentTarget.getBoundingClientRect())
        }
      >
        <IconFilter size={15} />
        {activeFilters > 0 && <span aria-hidden="true">{activeFilters}</span>}
      </button>
      <button
        type="button"
        aria-label="Refresh"
        className="iconbtn"
        onClick={() => setPagination({})}
      >
        <IconRefresh size={15} />
      </button>
    </div>
  );
  return (
    <section
      className="permissions-activity"
      data-why={selected ? true : undefined}
      aria-label="Permissions Activity"
    >
      <h2 ref={heading} tabIndex={-1} className="sr-only">
        Permissions Activity
      </h2>
      {toolbarHost ? createPortal(controls, toolbarHost) : controls}
      <div className="permission-activity-results">
        {lookupError && <p role="alert">{lookupError}</p>}
        {filterAnchor && (
          <Popover
            ref={filterPanel}
            id={`${fieldsId}-panel`}
            anchor={filterAnchor}
            triggerRef={filterTrigger}
            className="permission-activity-filter-panel"
            aria-label="Activity filters"
            onClose={() => setFilterAnchor(null)}
            onEscape={() => {
              setFilterAnchor(null);
              filterTrigger.current?.focus();
            }}
          >
            <label>
              Agent
              <SelectField
                ariaLabel="Agent"
                value={filters.session}
                options={namedOptions(sessions, filters.session, 'All agents', 'Selected agent')}
                onChange={(value) => change('session', value)}
              />
            </label>
            <label>
              Decision
              <SelectField
                ariaLabel="Decision"
                value={filters.decision}
                options={[
                  { value: '', label: 'All decisions' },
                  { value: 'allow', label: 'Allow' },
                  { value: 'ask', label: 'Ask' },
                  { value: 'deny', label: 'Deny' },
                ]}
                onChange={(value) => change('decision', value as Filters['decision'])}
              />
            </label>
            <label>
              Since
              <SelectField
                ariaLabel="Since"
                value={filters.sincePreset}
                options={[
                  { value: '', label: 'Any time' },
                  { value: 'hour', label: 'Last hour' },
                  { value: 'today', label: 'Today' },
                  { value: 'week', label: 'Last 7 days' },
                  { value: 'custom', label: 'Date range…' },
                ]}
                onChange={(value) => change('sincePreset', value)}
              />
            </label>
            {filters.sincePreset === 'custom' && (
              <>
                <label>
                  From{' '}
                  <input
                    type="datetime-local"
                    value={filters.since}
                    onChange={(event) => change('since', event.target.value)}
                  />
                </label>
                <label>
                  Until{' '}
                  <input
                    type="datetime-local"
                    value={filters.until}
                    onChange={(event) => change('until', event.target.value)}
                  />
                </label>
              </>
            )}
            <label>
              Program
              <SelectField
                ariaLabel="Program"
                value={filters.cli}
                options={[
                  { value: '', label: 'All programs' },
                  ...CLI_KINDS.map((cli) => ({ value: cli, label: MCP_STR.cliName[cli] })),
                ]}
                onChange={(value) => change('cli', value as Filters['cli'])}
              />
            </label>
            <label>
              Tool
              <SelectField
                ariaLabel="Tool"
                value={filters.action}
                options={[
                  { value: '', label: 'All tools' },
                  ...[...new Set([...TOOL_NAMES, ...rows.map(({ action }) => action)])].map(
                    (value) => ({ value, label: value }),
                  ),
                ]}
                onChange={(value) => change('action', value)}
              />
            </label>
            <label>
              Machine
              <SelectField
                ariaLabel="Machine"
                value={filters.machine}
                options={namedOptions(
                  machines,
                  filters.machine,
                  'All machines',
                  'Selected machine',
                )}
                onChange={(value) => change('machine', value)}
              />
            </label>
            <label>
              Source
              <SelectField
                ariaLabel="Source"
                value={filters.lane}
                options={[
                  { value: '', label: 'All sources' },
                  { value: 'conduit', label: 'Conduit' },
                  { value: 'observed', label: 'Observed' },
                  { value: 'note', label: 'Note' },
                ]}
                onChange={(value) => change('lane', value as Filters['lane'])}
              />
            </label>
            <button
              type="button"
              className="btn btn--sm"
              disabled={!activeFilters}
              onClick={() => {
                setFilters({
                  session: '',
                  cli: '',
                  machine: '',
                  decision: '',
                  action: '',
                  sincePreset: '',
                  since: '',
                  until: '',
                  lane: '',
                });
                setPagination({});
                setSelected(null);
                setFocusIndex(0);
              }}
            >
              Clear
            </button>
          </Popover>
        )}
        {!writable && (
          <p role="status">Activity recording is unavailable; the history may have gaps.</p>
        )}
        {loading && rows.length > 0 && <StatusMessage>Loading activity…</StatusMessage>}
        <Loading
          ready={!loading || rows.length > 0}
          kind="rows"
          label="Loading activity…"
          room={240}
        >
          {error && <p role="alert">{error}</p>}
          {!loading && !error && rows.length === 0 && <p>No activity</p>}
          {rows.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Agent</th>
                  <th>Tool</th>
                  <th>Target</th>
                  <th>Decision</th>
                  <th>Decided by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr
                    key={row.id}
                    aria-current={selected?.id === row.id ? 'true' : undefined}
                    onClick={() => {
                      setFocusIndex(index);
                      setSelected(row);
                    }}
                  >
                    <td>
                      <time dateTime={row.at}>{activityTime(row.at)}</time>
                    </td>
                    <td>{actor(row)}</td>
                    <td aria-label={row.action}>
                      <button
                        type="button"
                        className="permission-activity-entry"
                        ref={(node) => {
                          rowRefs.current[index] = node;
                        }}
                        tabIndex={focusIndex === index ? 0 : -1}
                        onFocus={() => setFocusIndex(index)}
                        onClick={() => setSelected(row)}
                        aria-label={`Why · ${row.action} · ${actor(row)}`}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault();
                            const nextIndex = Math.max(
                              0,
                              Math.min(rows.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)),
                            );
                            setFocusIndex(nextIndex);
                            rowRefs.current[nextIndex]?.focus();
                          }
                        }}
                      >
                        <code>{row.action === 'gap' ? 'Activity gap' : row.action}</code>
                        <small className="permission-activity-compact">
                          {actor(row)}
                          {row.target ? ` → ${row.target}` : ''}
                        </small>
                      </button>
                    </td>
                    <td>{row.target ?? '—'}</td>
                    <td className="permission-activity-decision" data-decision={row.decision}>
                      {row.decision ? row.decision[0].toUpperCase() + row.decision.slice(1) : '—'}
                    </td>
                    <td>{row.decidedBy || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Loading>
        {next && !loading && !error && (
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setPagination({ before: next })}
          >
            Load more
          </button>
        )}
      </div>
      {selected && (
        <div className="permissions-activity__why">
          <PermissionsActivityWhy
            machineNameOf={machineName}
            key={JSON.stringify([selected.id, selected.at])}
            row={selected}
            sessionNameOf={sessionName}
            canAllowOnce={
              !!allowOnce &&
              !!selected.trace?.winnerDigest &&
              sessions.some((session) => session.id === selected.principal.sessionId)
            }
            canEditException={
              !!onAddException &&
              sessions.some((session) => session.id === selected.principal.sessionId)
            }
            onAllowOnce={(row) => allowOnce?.(row.id, row.at) ?? Promise.resolve(false)}
            onAddException={(source) => onAddException?.(source)}
            onClose={closeWhy}
          />
        </div>
      )}
    </section>
  );
}
