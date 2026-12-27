import type { Collection } from '@conduit/protocol/network/library';
import { Pencil, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { ComboField } from '../../components/combo-field';
import { SelectField } from '../../components/select-field';
import { useChips } from '../../motion/chips';
import { DashPanel } from '../../shell/dashboard-panel';
import { Dialog, Icon, Person, useLibrary } from './common';
import { covers, label } from './data';
import { shown } from './shown';

export function Roles({ roles, set }: { roles: string[]; set(roles: string[]): void }) {
  const { local, machines, collections } = useLibrary();
  const [adding, toggle] = useState(false),
    [name, edit] = useState('');
  const options = new Set([
    ...(local?.roles ?? []),
    ...machines.flatMap((one) => one.status?.roles ?? []),
    ...collections.flatMap((c) => c.agentRoles),
  ]);
  const field = useRef<HTMLDivElement>(null);
  useChips(field, ':scope > :not([data-chip])');
  return (
    <div ref={field} className="lib-field">
      {roles.map((role) => (
        <button
          key={role}
          data-chip={role}
          className="lib-tag"
          title={`Remove ${shown(role)}`}
          aria-label={`Remove ${shown(role)}`}
          onClick={() => set(roles.filter((r) => r !== role))}
        >
          {shown(role)}
        </button>
      ))}
      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) set([...new Set([...roles, name.trim()])]);
            edit('');
            toggle(false);
          }}
        >
          <ComboField
            aria-label="Agent role"
            className="modal__input"
            maxLength={64}
            value={name}
            options={[...options].map((r) => ({ value: r, label: shown(r) }))}
            onChange={edit}
          />
          <button className="btn btn--ghost">Add</button>
        </form>
      ) : (
        <Icon name="Add agent role" onClick={() => toggle(true)}>
          <Plus size={14} />
        </Icon>
      )}
    </div>
  );
}
function Space({ id }: { id: string }) {
  const { dir } = useLibrary();
  const space = dir.spaces.find((s) => s.id === id);
  if (!space) return null;
  return (
    <>
      <span className="lib-grow">{shown(space.name)}</span>
      {space.people
        .filter((p) => p !== dir.me)
        .map((p) => (
          <Person key={p} id={p} />
        ))}
    </>
  );
}
function AccessEditor({ initial, close }: { initial: Collection; close(): void }) {
  const { api, dir, run, busy, refresh } = useLibrary();
  const [draft, set] = useState(initial),
    [adding, toggle] = useState(false);
  const spaces = dir.spaces.filter((s) => s.network === api.network);
  function person(id: string, patch: Partial<Collection['people'][number]>) {
    set({ ...draft, people: draft.people.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  }
  return (
    <Dialog
      title={`Who can use ${shown(initial.name)}`}
      close={close}
      actions={
        <button
          className="btn btn--primary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await api.save(draft);
              close();
              refresh();
            })
          }
        >
          Save
        </button>
      }
    >
      {spaces.length > 0 && <strong>Spaces</strong>}
      {spaces.map((s) => (
        <label key={s.id} className="lib-row">
          <input
            type="checkbox"
            checked={draft.spaces.includes(s.id)}
            onChange={(e) =>
              set({
                ...draft,
                spaces: e.target.checked
                  ? [...draft.spaces, s.id]
                  : draft.spaces.filter((id) => id !== s.id),
              })
            }
          />
          <Space id={s.id} />
        </label>
      ))}
      <strong>Agent roles</strong>
      <Roles roles={draft.agentRoles} set={(agentRoles) => set({ ...draft, agentRoles })} />
      <strong>People</strong>
      {draft.people.map((p) => (
        <div key={p.id} className="lib-field">
          <Person id={p.id} />
          <span>{shown(dir.people.find((x) => x.id === p.id)?.name ?? '')}</span>
          <SelectField
            ariaLabel="Access"
            value={p.level}
            options={[
              { value: 'read', label: 'Read' },
              { value: 'read-propose', label: 'Read and propose' },
            ]}
            onChange={(v) => person(p.id, { level: v === 'read' ? 'read' : 'read-propose' })}
          />
          <label>
            <input
              type="checkbox"
              checked={p.agentsToo}
              onChange={(e) => person(p.id, { agentsToo: e.target.checked })}
            />{' '}
            Also their agents
          </label>
          <Icon
            name="Remove person"
            onClick={() => set({ ...draft, people: draft.people.filter((x) => x !== p) })}
          >
            <X size={14} />
          </Icon>
        </div>
      ))}
      <div className="lib-field">
        {adding ? (
          dir.people
            .filter(
              (p) =>
                p.id !== dir.me &&
                !draft.people.some((x) => x.id === p.id) &&
                p.roles.some((r) => r.network === api.network),
            )
            .map((p) => (
              <button
                className="btn btn--ghost"
                key={p.id}
                onClick={() => {
                  set({
                    ...draft,
                    people: [...draft.people, { id: p.id, level: 'read', agentsToo: false }],
                  });
                  toggle(false);
                }}
              >
                {shown(p.name)}
              </button>
            ))
        ) : (
          <Icon name="Add person" onClick={() => toggle(true)}>
            <Plus size={14} />
          </Icon>
        )}
      </div>
    </Dialog>
  );
}
export function Access({ path }: { path: string }) {
  const { collections, canShare, dir, savedAt } = useLibrary();
  const [editing, edit] = useState<Collection>();
  const all = collections.filter((c) => covers(c, path));
  const own = all.find((c) => c.paths.length === 1 && c.paths[0] === path);
  const spaces = [...new Set(all.flatMap((c) => c.spaces))].filter((id) =>
    dir.spaces.some((space) => space.id === id),
  );
  const roles = [...new Set(all.flatMap((c) => c.agentRoles))];
  // A directory made from the saved copy can't name anybody.
  const people =
    savedAt !== undefined && !dir.people.length
      ? []
      : [...new Set(all.flatMap((c) => c.people.map((p) => p.id)))];
  if (!canShare && !spaces.length && !roles.length && !people.length) return null;
  return (
    <DashPanel as="aside" surface="col-2" className="lib-access">
      <div className="lib-row">
        <strong className="lib-grow">Access</strong>
        {canShare && (
          <Icon
            name="Edit access"
            onClick={() =>
              edit(
                own ?? {
                  id: crypto.randomUUID(),
                  name: label(path),
                  paths: [path],
                  spaces: [],
                  people: [],
                  agentRoles: [],
                },
              )
            }
          >
            <Pencil size={13} />
          </Icon>
        )}
      </div>
      <div className="lib-stack">
        {spaces.map((id) => (
          <div key={id} className="lib-line">
            <Space id={id} />
          </div>
        ))}
        {roles.length > 0 && (
          <div className="lib-field-inline">
            {roles.map((r) => (
              <span className="lib-tag" key={r}>
                {shown(r)}
              </span>
            ))}
          </div>
        )}
        {people.length > 0 && (
          <div className="lib-line">
            {people.map((p) => (
              <Person key={p} id={p} />
            ))}
          </div>
        )}
        {canShare &&
          all
            .filter((c) => c !== own)
            .map((c) => (
              <div key={c.id} className="lib-line">
                <span className="lib-grow">{shown(c.name)}</span>
                <Icon name={`Edit ${shown(c.name)} access`} onClick={() => edit(c)}>
                  <Pencil size={13} />
                </Icon>
              </div>
            ))}
      </div>
      {editing && <AccessEditor initial={editing} close={() => edit(undefined)} />}
    </DashPanel>
  );
}
