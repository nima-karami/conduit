import { Check, ChevronLeft, ChevronRight, Circle } from 'lucide-react';
import { useState } from 'react';
import { SelectField } from '../../components/select-field';
import type { Open } from './changes';
import { Author, Dialog, Icon, State, useLibrary, useLoad, when } from './common';
import type { FrictionEntry } from './data';
import { shown } from './shown';

export function Friction({ adding, close, open }: { adding: boolean; close(): void; open: Open }) {
  const { api, busy, query, sort, filter, run, refresh, savedAt } = useLibrary();
  const [item, pick] = useState<FrictionEntry>(),
    [link, setLink] = useState('');
  const [entryId, setEntryId] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState<string>();
  const [pages, page] = useState<string[]>([]);
  const { data, error } = useLoad(JSON.stringify([api.network, pages]), () =>
    api.friction(pages.at(-1)),
  );
  const changes = useLoad(api.network, api.changes);
  if (!data) return <State error={error} />;
  const rows = data.entries
    .filter(
      (e) =>
        (!filter.length || filter.includes(e.handled ? 'Handled' : 'Open')) &&
        [e.what, e.project, e.causes].join(' ').toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'name'
        ? a.what.localeCompare(b.what)
        : sort === 'reverse'
          ? a.at - b.at
          : b.at - a.at,
    );
  return (
    <div className="lib-list">
      {rows.map((e) => (
        <div className="lib-row" key={e.id}>
          <Author actor={e.by} />
          <button
            className="lib-link lib-grow"
            onClick={() => {
              pick(e);
              setLink(e.change ?? '');
            }}
          >
            {shown(e.what)}
          </button>
          <span className="lib-muted">{when(e.at)}</span>
          {savedAt === undefined && (
            <Icon
              name={e.handled ? 'Reopen' : 'Mark handled'}
              onClick={() =>
                run(async () => {
                  await api.handled(e.id, !e.handled);
                  refresh();
                })
              }
            >
              {e.handled ? <Check size={15} className="lib-ok" /> : <Circle size={12} />}
            </Icon>
          )}
        </div>
      ))}
      {!rows.length && <State empty="No entries" />}
      {!!pages.length && (
        <Icon name="Newer entries" onClick={() => page(pages.slice(0, -1))}>
          <ChevronLeft size={16} />
        </Icon>
      )}
      {data.more && data.entries.length > 0 && (
        <Icon
          name="Older entries"
          onClick={() => page([...pages, data.entries[data.entries.length - 1].id])}
        >
          <ChevronRight size={16} />
        </Icon>
      )}
      {adding && (
        <Dialog
          title="Add entry"
          close={() => {
            setNote(undefined);
            close();
          }}
          actions={
            <button className="btn btn--primary" form="lib-entry" disabled={busy}>
              Add
            </button>
          }
        >
          <form
            id="lib-entry"
            className="lib-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              run(async () => {
                const text = (name: string) => String(f.get(name) ?? '');
                const earlier = await api.add({
                  id: entryId,
                  what: text('what'),
                  project: text('project') || undefined,
                  causes: text('causes') || undefined,
                });
                setEntryId(crypto.randomUUID());
                setNote(earlier ? 'The earlier text is already added.' : undefined);
                if (!earlier) close();
                refresh();
              });
            }}
          >
            <textarea
              className="modal__input"
              placeholder="What happened?"
              aria-label="What happened?"
              name="what"
              required
              maxLength={4000}
            />
            <input
              className="modal__input"
              name="project"
              aria-label="Project"
              placeholder="Project"
              maxLength={80}
            />
            <textarea
              className="modal__input"
              name="causes"
              aria-label="Possible causes"
              placeholder="Possible causes"
              maxLength={4000}
            />
            {note && <span role="status">{note}</span>}
          </form>
        </Dialog>
      )}
      {item && (
        <Dialog
          title={shown(item.what)}
          close={() => pick(undefined)}
          actions={
            <button
              disabled={busy}
              className="btn btn--primary"
              onClick={() =>
                run(async () => {
                  await api.handled(item.id, true, link || undefined);
                  pick(undefined);
                  refresh();
                })
              }
            >
              Handled
            </button>
          }
        >
          <div>{shown(item.project ?? '')}</div>
          <div>{shown(item.causes ?? '', true)}</div>
          {item.change && (
            <button
              className="lib-link"
              onClick={() =>
                run(async () => {
                  if (item.change) open(await api.change(item.change));
                })
              }
            >
              View change
            </button>
          )}
          <SelectField
            ariaLabel="Link change"
            value={link}
            options={[
              { value: '', label: 'No change' },
              ...(changes.data?.map((c) => ({ value: c.id, label: shown(c.reason) || c.id })) ??
                []),
            ]}
            onChange={setLink}
          />
        </Dialog>
      )}
    </div>
  );
}
