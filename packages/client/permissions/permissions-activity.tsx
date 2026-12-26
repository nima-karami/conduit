import { StatusMessage } from '@conduit/ui/status-message';
import type { ActivityEntry, ActivityLookup } from '@conduit/workspace/conduit-mcp/activity-log';
import type { ActivityPage, ActivityQuery } from '@conduit/workspace/conduit-mcp/activity-query';
import { CLI_KINDS } from '@conduit/workspace/conduit-mcp/tool-policy';
import { split } from '@conduit/workspace/contracts/machine-id';
import { useEffect, useId, useRef, useState } from 'react';
import type { BackHandler } from '../agent-setup/mcp-section';
import { subscribe } from '../bridge';
import { ComboField } from '../components/combo-field';
import { SelectField } from '../components/select-field';
import { useDisplayHandle } from '../messages/display-handle';
import { Loading } from '../motion/loading';
import { type ActivityExceptionSource, PermissionsActivityWhy } from './permissions-activity-why';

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
  since: string;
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
}) {
  const fieldsId = useId();
  const display = useDisplayHandle();
  const [filters, setFilters] = useState<Filters>({
    session: sessionId ?? '',
    cli: '',
    machine: machineId ?? '',
    decision: '',
    action: '',
    since: '',
    lane: '',
  });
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
    const since = filters.since ? new Date(filters.since) : null;
    void getActivity({
      ...(filters.session ? { sessionId: filters.session } : {}),
      ...(filters.cli ? { cli: filters.cli } : {}),
      ...(filters.machine ? { machineId: filters.machine } : {}),
      ...(filters.decision ? { decision: filters.decision } : {}),
      ...(filters.action.trim() ? { action: filters.action.trim() } : {}),
      ...(since && Number.isFinite(since.getTime()) ? { since: since.toISOString() } : {}),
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
      row.principal.handle && display(row.principal.handle, machineName(row.principal.machineId)),
      sessionName(row.principal.sessionId),
      !split(row.principal.handle ?? '').machine &&
        (machineName(row.principal.machineId) ?? (row.principal.machineId && 'another machine')),
    ]
      .filter(Boolean)
      .join(' · ') || 'Unknown';
  return (
    <section className="permissions-activity" aria-label="Permissions Activity">
      <header className="permissions-activity__header">
        <h1 ref={heading} tabIndex={-1}>
          Permissions Activity
        </h1>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => {
            setPagination({});
          }}
        >
          Refresh
        </button>
      </header>
      {lookupError && <p role="alert">{lookupError}</p>}
      <div className="permissions-activity__filters">
        <label>
          Session{' '}
          <ComboField
            aria-label="Session"
            value={filters.session}
            options={sessions.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(value) => change('session', value)}
            placeholder="All sessions (ID)"
          />
        </label>{' '}
        <label htmlFor={`${fieldsId}-cli`}>
          Agent kind{' '}
          <SelectField
            id={`${fieldsId}-cli`}
            ariaLabel="Agent kind"
            value={filters.cli}
            options={[
              { value: '', label: 'All agents' },
              ...CLI_KINDS.map((cli) => ({ value: cli, label: cli })),
            ]}
            onChange={(value) => change('cli', value as Filters['cli'])}
          />
        </label>{' '}
        <label>
          Machine{' '}
          <ComboField
            aria-label="Machine"
            value={filters.machine}
            options={machines.map((m) => ({ value: m.id, label: m.name }))}
            onChange={(value) => change('machine', value)}
            placeholder="All machines (ID)"
          />
        </label>{' '}
        <label htmlFor={`${fieldsId}-decision`}>
          Decision{' '}
          <SelectField
            id={`${fieldsId}-decision`}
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
        </label>{' '}
        <label>
          Action{' '}
          <input
            value={filters.action}
            onChange={(e) => change('action', e.target.value)}
            placeholder="Exact action"
          />
        </label>{' '}
        <label>
          Since{' '}
          <input
            type="datetime-local"
            value={filters.since}
            onChange={(e) => change('since', e.target.value)}
          />
        </label>{' '}
        <label htmlFor={`${fieldsId}-lane`}>
          Source{' '}
          <SelectField
            id={`${fieldsId}-lane`}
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
      </div>
      {!writable && (
        <p role="status">Activity recording is unavailable; the history may have gaps.</p>
      )}
      {loading &&
        (rows.length > 0 ? (
          <StatusMessage>Loading activity…</StatusMessage>
        ) : (
          <span className="sr-only" role="status">
            Loading activity…
          </span>
        ))}
      <Loading ready={!loading || rows.length > 0} rows={6}>
        {error && <p role="alert">{error}</p>}
        {!loading && !error && rows.length === 0 && <p>No activity found.</p>}
        {rows.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Source</th>
                <th>Actor</th>
                <th>Agent</th>
                <th>Tool / action</th>
                <th>Target</th>
                <th>Decision</th>
                <th>Decided by</th>
                <th>Duration</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.id}>
                  <td data-label="Time">
                    <time dateTime={row.at}>{new Date(row.at).toLocaleString()}</time>
                  </td>
                  <td data-label="Source">
                    {row.lane === 'observed'
                      ? 'Observed'
                      : row.lane === 'conduit'
                        ? 'Conduit'
                        : 'Note'}
                  </td>
                  <td data-label="Actor">{actor(row)}</td>
                  <td data-label="Agent">{row.cli ?? '—'}</td>
                  <td data-label="Tool / action">
                    {row.action === 'gap' ? 'Activity gap' : row.action}
                  </td>
                  <td data-label="Target">{row.target ?? '—'}</td>
                  <td data-label="Decision">{row.decision ?? '—'}</td>
                  <td data-label="Decided by">{row.decidedBy || '—'}</td>
                  <td data-label="Duration">
                    {row.durationMs === null ? '—' : `${row.durationMs} ms`}
                  </td>
                  <td data-label="Details">
                    <button
                      type="button"
                      className="btn btn--sm"
                      ref={(node) => {
                        rowRefs.current[index] = node;
                      }}
                      tabIndex={focusIndex === index ? 0 : -1}
                      onFocus={() => setFocusIndex(index)}
                      onClick={() => setSelected(row)}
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
                      Why
                    </button>
                  </td>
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
      {selected && (
        <div className="permissions-activity__why">
          <PermissionsActivityWhy
            machineNameOf={machineName}
            key={JSON.stringify([selected.id, selected.at])}
            row={selected}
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
