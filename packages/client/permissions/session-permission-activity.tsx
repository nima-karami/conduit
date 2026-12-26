import type { ActivityEntry } from '@conduit/workspace/conduit-mcp/activity-log';
import type { ActivityPage, ActivityQuery } from '@conduit/workspace/conduit-mcp/activity-query';
import { useEffect, useState } from 'react';
import { Loading } from '../motion/loading';

export function SessionPermissionActivity({
  sessionId,
  getActivity,
  onOpenActivity,
}: {
  sessionId: string;
  onOpenActivity?(item: Pick<ActivityEntry, 'id' | 'at'>): void;
  getActivity(query: ActivityQuery): Promise<ActivityPage | null>;
}) {
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; page: ActivityPage }
  >({ kind: 'loading' });
  useEffect(() => {
    let active = true;
    setState({ kind: 'loading' });
    void getActivity({ sessionId, limit: 5 }).then(
      (page) => {
        if (!active) return;
        if (!page) setState({ kind: 'error', message: 'Activity could not be loaded.' });
        else if (page.error) setState({ kind: 'error', message: page.error });
        else setState({ kind: 'ready', page });
      },
      () => {
        if (active) setState({ kind: 'error', message: 'Activity could not be loaded.' });
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, getActivity]);
  return (
    <section className="session-permissions__section" aria-label="Recent activity">
      <h3 className="session-permissions__heading">Recent activity</h3>
      {state.kind === 'loading' && (
        <span className="sr-only" role="status">
          Loading activity…
        </span>
      )}
      <Loading ready={state.kind !== 'loading'} rows={3}>
        {state.kind === 'loading' ? null : state.kind === 'error' ? (
          <p role="alert">{state.message}</p>
        ) : state.page.rows.length === 0 ? (
          <p>No recent activity for this session.</p>
        ) : (
          <ul className="session-permissions__activity">
            {state.page.rows.map((row) => (
              <li key={row.id}>
                <time dateTime={row.at}>{new Date(row.at).toLocaleString()}</time>
                {' · '}
                {row.action}
                {row.target ? ` · ${row.target}` : ''}
                {row.decision ? ` · ${row.decision}` : ''}
                {row.outcome ? ` · ${row.outcome}` : ''}
                {row.summary ? ` · ${row.summary}` : ''}
                {onOpenActivity && row.count === null && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => onOpenActivity({ id: row.id, at: row.at })}
                  >
                    Why
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loading>
    </section>
  );
}
