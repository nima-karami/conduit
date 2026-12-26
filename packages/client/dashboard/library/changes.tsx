import type { LibraryChange } from '@conduit/protocol/network/library';
import { useEffect, useRef } from 'react';
import { Author, authorName, State, useLibrary, useLoad } from './common';
import { label, pending } from './data';
import { shown } from './shown';
/** `more`: others came with it, so settling it leads to the list of changes. */
export type Open = (change: LibraryChange, more?: boolean) => void;
export function Changes({ open }: { open: Open }) {
  const { api, query, sort, filter, dir, local, run, left, savedAt } = useLibrary();
  const { data, error } = useLoad(JSON.stringify([api.network, filter]), async () => {
    const items = (await api.changes()).filter((c) =>
      filter.length
        ? filter.some((f) => f.toLowerCase().replaceAll(' ', '_') === c.state)
        : pending(c),
    );
    return items;
  });
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!data || !left.current) return;
    const row = [...(list.current?.children ?? [])].find(
      (el) => el instanceof HTMLElement && el.dataset.change === left.current,
    );
    left.current = undefined;
    row?.querySelector('button')?.focus();
  }, [data, left]);
  if (!data) return <State error={error} />;
  const rows = data
    .filter((c) =>
      [...c.names, c.reason, authorName(dir, c.author)]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'name'
        ? (a.names[0] ?? a.reason).localeCompare(b.names[0] ?? b.reason)
        : sort === 'reverse'
          ? a.at - b.at
          : b.at - a.at,
    );
  return (
    <div className="lib-list" ref={list}>
      {local?.refused.map((item) => (
        <details key={item.id}>
          <summary>{shown(item.error)}</summary>
          <textarea readOnly value={shown(JSON.stringify(item.files, null, 2), true)} />
        </details>
      ))}
      {rows.map((c) => (
        <div className="lib-row" key={c.id} data-change={c.id}>
          <Author actor={c.author} />
          <button
            className="lib-link lib-grow"
            onClick={() => run(async () => open(await api.change(c.id)))}
          >
            <strong title={c.names.map((name) => shown(name)).join('\n')}>
              {c.names.map((name) => shown(label(name))).join(', ')}
              {c.count > c.names.length ? ` +${c.count - c.names.length}` : ''}
            </strong>{' '}
            <span className="lib-muted">{shown(c.reason)}</span>
          </button>
          {c.state === 'out_of_date' && <span className="lib-tag">Out of date</span>}
          {savedAt === undefined && (
            <button
              className={
                c.state === 'pending' ? 'btn btn--primary btn--sm' : 'btn btn--ghost btn--sm'
              }
              onClick={() => run(async () => open(await api.change(c.id)))}
            >
              {c.state === 'out_of_date' ? 'Update' : 'Review'}
            </button>
          )}
        </div>
      ))}
      {!rows.length && <State empty="No changes" />}
    </div>
  );
}
